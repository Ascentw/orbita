//! Conferir um ponto inteiro e restaurar em outra pasta.
use super::*;

/// Reabre e decifra tudo que um ponto usa. Diz quais arquivos não voltariam.
pub fn check(root: &Path, vault: &Vault, id: &str, tell: Tell) -> Result<Checked, String> {
    let point = load(root, vault, id)?;
    let pieces = |e: &Entry| {
        [Some(e.piece.clone()), e.open.clone()]
            .into_iter()
            .flatten()
    };
    let total = point.entries.iter().flat_map(pieces).map(|p| p.size).sum();
    let mut seen: HashMap<String, Option<String>> = HashMap::new();
    let (mut base, mut failed) = (0, vec![]);
    for entry in &point.entries {
        for piece in pieces(entry) {
            say(tell, "check", base, total)?;
            let why = match seen.get(&piece.sum) {
                Some(why) => why.clone(),
                None => {
                    let mut tick = |done| say(tell, "check", base + done, total);
                    let why = read_piece(root, vault, &piece, &mut io::sink(), &mut tick).err();
                    if why.as_deref() == Some(CANCELLED) {
                        return Err(CANCELLED.into());
                    }
                    seen.insert(piece.sum.clone(), why.clone());
                    why
                }
            };
            base += piece.size;
            if let Some(why) = why {
                failed.push(Failed {
                    path: entry.path.clone(),
                    why,
                });
                break;
            }
        }
    }
    Ok(Checked {
        made: point.made,
        files: point.entries.len(),
        failed,
    })
}

/// Restaura um ponto em `to`, nova ou vazia. As originais não são tocadas.
pub fn restore(
    places: &Places,
    root: &Path,
    vault: &Vault,
    id: &str,
    to: &Path,
    tell: Tell,
) -> Result<Restored, String> {
    scope::target(places, root, to)?;
    let point = load(root, vault, id)?;
    let mut names = HashSet::new();
    if !point
        .entries
        .iter()
        .all(|e| covered(&e.path).is_some() && names.insert(e.path.to_lowercase()))
    {
        return Err(
            "A lista deste ponto tem um caminho inválido ou repetido. Nada foi restaurado.".into(),
        );
    }
    let total = point.entries.iter().map(|e| e.piece.size).sum::<u64>();
    room(to, total + SPARE)?;
    fs::create_dir_all(to).map_err(|e| explain(&e))?;
    let mut out = Restored {
        files: 0,
        rebuilt: 0,
        failed: vec![],
    };
    let mut base = 0;
    for entry in &point.entries {
        let mut tick = |done| say(tell, "restore", base + done, total);
        tick(0)?;
        match put_back(root, vault, entry, &to.join(&entry.path), &mut tick) {
            Ok(rebuilt) => {
                out.files += 1;
                out.rebuilt += usize::from(rebuilt);
            }
            Err(e) if e.all => return Err(e.why),
            Err(e) => out.failed.push(Failed {
                path: entry.path.clone(),
                why: e.why,
            }),
        }
        base += entry.piece.size;
    }
    Ok(out)
}
/// Devolve `true` quando o arquivo precisou ser protegido de novo para este Windows.
fn put_back(
    root: &Path,
    vault: &Vault,
    entry: &Entry,
    file: &Path,
    tick: vault::Tick,
) -> Result<bool, Stop> {
    let mut remade = None;
    if let Some(piece) = &entry.open {
        let mut raw = vec![];
        let intact = read_piece(root, vault, &entry.piece, &mut raw, &mut |_| Ok(())).is_ok();
        if !intact || vault::windows(&mut raw, false).is_err() {
            let mut plain = vec![];
            read_piece(root, vault, piece, &mut plain, &mut |_| Ok(())).map_err(only)?;
            let made = vault::windows(&mut plain, true);
            vault::wipe(&mut plain);
            remade = Some(made.map_err(only)?);
        }
    }
    let dir = file
        .parent()
        .ok_or_else(|| "Pasta de destino inválida.".to_owned())?;
    fs::create_dir_all(dir).map_err(|e| explain(&e))?;
    let mut out = Out::new(file)?;
    let done = (|| {
        let expected = match &remade {
            Some(data) => {
                out.write_all(data).map_err(|e| explain(&e))?;
                (hex(&vault::sum(data)?), data.len() as u64)
            }
            None => {
                read_piece(root, vault, &entry.piece, &mut out, tick).map_err(|why| Stop {
                    all: out.broken.is_some() || why == CANCELLED,
                    why,
                })?;
                (entry.piece.sum.clone(), entry.piece.size)
            }
        };
        let dates = fs::FileTimes::new()
            .set_modified(moment(entry.modified))
            .set_created(moment(entry.created));
        out.file.set_times(dates).map_err(|e| explain(&e))?;
        out.finish()?;
        // Lê de volta do disco, em vez de confiar no que foi pedido para gravar.
        let mut back = open_read(file)?;
        let mut sum = vault::Sum::new()?;
        let mut block = vec![0; vault::BLOCK];
        let mut size = 0;
        loop {
            let got = back.read(&mut block).map_err(|e| explain(&e))?;
            if got == 0 {
                break;
            }
            sum.add(&block[..got])?;
            size += got as u64;
        }
        if (hex(&sum.done()?), size) != expected {
            return Err("O disco não devolveu o que foi gravado. Tente outra pasta.".to_owned())?;
        }
        Ok(())
    })();
    drop(out);
    if let Err(e) = done {
        let _ = fs::remove_file(file);
        return Err(e);
    }
    Ok(remade.is_some())
}
/// Data do Windows, contada em passos de 100 ns desde 1601.
fn moment(ticks: u64) -> SystemTime {
    const EPOCH: u64 = 116_444_736_000_000_000;
    let span = |n: u64| Duration::new(n / 10_000_000, (n % 10_000_000 * 100) as u32);
    if ticks >= EPOCH {
        UNIX_EPOCH + span(ticks - EPOCH)
    } else {
        UNIX_EPOCH - span(EPOCH - ticks)
    }
}
