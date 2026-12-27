use super::*;
use crate::tests::Scratch;
use std::fs;

fn put(vault: &Vault, data: &[u8]) -> Vec<u8> {
    let mut out = vec![];
    let made = vault
        .seal(OBJECT, &mut &data[..], &mut out, &mut |_| Ok(()))
        .unwrap();
    assert_eq!(made, (sum(data).unwrap(), data.len() as u64));
    out
}
fn get(vault: &Vault, data: &[u8]) -> Result<Vec<u8>, String> {
    let mut out = vec![];
    vault
        .unseal(
            OBJECT,
            &mut &data[..],
            data.len() as u64,
            &mut out,
            &mut |_| Ok(()),
        )
        .map(|_| out)
}
fn sample(len: usize) -> Vec<u8> {
    (0..len).map(|i| (i % 251) as u8).collect()
}
/// Troca um texto guardado em claro no arquivo do cofre, nas duas vias.
fn tamper(dir: &Path, field: &str) {
    for name in FILES {
        let file = dir.join(name);
        let mut v: serde_json::Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
        v[field] = "00".repeat(180).into();
        fs::write(file, v.to_string()).unwrap();
    }
}

#[test]
fn sha256_matches_the_published_value() {
    assert_eq!(
        hex(&sum(b"abc").unwrap()),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
}
#[test]
fn every_size_around_a_block_comes_back_and_nothing_stays_readable() {
    let vault = Fresh::new().unwrap().vault.clone();
    for len in [0, 1, BLOCK - 1, BLOCK, BLOCK + 1, 2 * BLOCK, 2 * BLOCK + 7] {
        let data = sample(len);
        let sealed = put(&vault, &data);
        assert!(get(&vault, &sealed).unwrap() == data, "{len}");
        // Cifrar de novo dá outro resultado: chave e nonce não se repetem.
        assert!(put(&vault, &data) != sealed, "{len}");
    }
    let sealed = put(&vault, &b"NUNCA-EM-CLARO".repeat(99));
    assert!(!sealed.windows(14).any(|w| w == b"NUNCA-EM-CLARO"));
}
#[test]
fn changed_cut_swapped_or_extended_data_is_refused() {
    let vault = Fresh::new().unwrap().vault.clone();
    let good = put(&vault, &sample(3 * BLOCK + 50));
    let row = BLOCK + 16;
    for at in [0, 7, 20, HEAD, HEAD + row + 3, good.len() - 1] {
        let mut bad = good.clone();
        bad[at] ^= 1;
        assert!(get(&vault, &bad).is_err(), "byte {at}");
    }
    // Corte dentro de um bloco, no limite exato de um bloco e logo após o cabeçalho.
    for len in [
        good.len() - 1,
        HEAD + 3 * row,
        HEAD + row,
        HEAD + 5,
        HEAD,
        3,
        0,
    ] {
        assert!(get(&vault, &good[..len]).is_err(), "corte em {len}");
    }
    let mut swapped = good[..HEAD].to_vec();
    swapped.extend(&good[HEAD + row..HEAD + 2 * row]);
    swapped.extend(&good[HEAD..HEAD + row]);
    swapped.extend(&good[HEAD + 2 * row..]);
    assert!(get(&vault, &swapped).is_err());
    let mut longer = good.clone();
    longer.extend(&good[HEAD..]);
    assert!(get(&vault, &longer).is_err());
    // Nem um ponto no lugar de um objeto, nem outro cofre.
    assert!(vault
        .unseal(
            POINT,
            &mut &good[..],
            good.len() as u64,
            &mut vec![],
            &mut |_| Ok(())
        )
        .is_err());
    assert!(get(&Fresh::new().unwrap().vault, &good).is_err());
}
#[test]
fn windows_opens_it_alone_and_the_code_opens_it_anywhere() {
    let temp = Scratch::new();
    let dir = temp.0.join("cofre");
    let fresh = Fresh::new().unwrap();
    let code = fresh.code().to_owned();
    assert!(!exists(&dir), "nada gravado antes de confirmar");
    let name = fresh.save(&dir).unwrap().name(&sum(b"x").unwrap()).unwrap();
    assert!(exists(&dir));
    assert_eq!(
        open(&dir, None).unwrap().name(&sum(b"x").unwrap()).unwrap(),
        name
    );
    for text in [
        code.clone(),
        code.to_lowercase().replace('-', " "),
        code.replace('0', "O").replace('1', "l"),
    ] {
        assert_eq!(
            open(&dir, Some(&text))
                .unwrap()
                .name(&sum(b"x").unwrap())
                .unwrap(),
            name
        );
    }
    for file in FILES {
        let raw = String::from_utf8(fs::read(dir.join(file)).unwrap()).unwrap();
        assert!(!raw.contains(&code) && !raw.contains(&code.replace('-', "")));
    }
    // Outro Windows: a parte do DPAPI não abre mais.
    tamper(&dir, "windows");
    assert_eq!(open(&dir, None).err(), Some(Refusal::NeedsCode));
    assert_eq!(
        open(&dir, Some(&code))
            .unwrap()
            .name(&sum(b"x").unwrap())
            .unwrap(),
        name
    );
}
#[test]
fn wrong_code_is_refused_even_on_the_same_windows() {
    let temp = Scratch::new();
    let dir = temp.0.join("cofre");
    let fresh = Fresh::new().unwrap();
    let code = fresh.code().to_owned();
    fresh.save(&dir).unwrap();
    let last = if code.ends_with('7') { "8" } else { "7" };
    let near = code[..code.len() - 1].to_owned() + last;
    for (text, part) in [
        (near.as_str(), "não abre"),
        (Fresh::new().unwrap().code(), "não abre"),
        ("", "32"),
        (&code[..20], "32"),
        (&code.replace(code.chars().next().unwrap(), "ç"), "32"),
    ] {
        let Err(Refusal::Other(e)) = open(&dir, Some(text)) else {
            panic!("abriu com {text}")
        };
        assert!(e.contains(part), "{e}");
    }
}
#[test]
fn the_second_key_file_covers_for_the_first_and_a_vault_is_never_replaced() {
    let temp = Scratch::new();
    let dir = temp.0.join("cofre");
    let name = Fresh::new()
        .unwrap()
        .save(&dir)
        .unwrap()
        .name(&sum(b"x").unwrap())
        .unwrap();
    assert!(Fresh::new().unwrap().save(&dir).is_err());
    fs::write(dir.join(FILES[0]), "{").unwrap();
    assert_eq!(
        open(&dir, None).unwrap().name(&sum(b"x").unwrap()).unwrap(),
        name
    );
    fs::remove_file(dir.join(FILES[0])).unwrap();
    assert!(exists(&dir));
    assert_eq!(
        open(&dir, None).unwrap().name(&sum(b"x").unwrap()).unwrap(),
        name
    );
    fs::write(dir.join(FILES[1]), "").unwrap();
    assert!(matches!(open(&dir, None), Err(Refusal::Other(_))));
}
