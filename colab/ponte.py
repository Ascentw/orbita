# Ponte entre o Órbita e o google-colab-cli 0.8.1, o programa oficial do Google.
# Uso: python -I ponte.py PASTA COMANDO [...]. Cada comando devolve uma linha de JSON e nada mais.
# Erro sai só como código curto. Endereço, chave e resposta do Google nunca são escritos.
# A credencial fica no cofre do Windows, num nome só do Órbita: não toca no login de outro uso do colab.
import contextlib, hashlib, json, os, re, shutil, subprocess, sys, tempfile, threading, time, uuid

PASTA = os.path.abspath(sys.argv[1])
CASA = os.path.join(PASTA, "casa")
COFRE = "Orbita-Colab-" + hashlib.sha256(os.path.normcase(PASTA).encode()).hexdigest()[:12]
USUARIO = "conta"
PERMISSOES = ["openid", "https://www.googleapis.com/auth/userinfo.email", "https://www.googleapis.com/auth/colaboratory"]
SEM_JANELA = getattr(subprocess, "CREATE_NO_WINDOW", 0)


class Falha(Exception):
    """Motivo conhecido, já no código que o Órbita entende."""


def cofre():
    # Direto no cofre do Windows. O keyring sozinho poderia escolher outro lugar.
    from keyring.backends.Windows import WinVaultKeyring
    return WinVaultKeyring()


def guardado():
    return cofre().get_password(COFRE, USUARIO)


class SemHistorico:
    def log_event(self, *_):
        pass


def oficial():
    """O estado do programa oficial, com arquivos e credencial do Órbita e sem registro em disco."""
    from colab_cli.client import Client, Prod
    from colab_cli.commands import ssh
    from colab_cli.common import state
    from colab_cli.state import SettingsStore, StateStore
    from google.auth.transport.requests import AuthorizedSession
    from google.oauth2.credentials import Credentials
    texto = guardado()
    if not texto:
        raise Falha("sem_login")

    def proibido(*_, **__):
        raise Falha("sumiu")

    # O ssh do programa cria uma máquina comum quando a sessão não existe. Aqui nunca.
    ssh._auto_create_session = proibido
    state._store = StateStore(os.path.join(CASA, "sessions.json"))
    state._settings_store = SettingsStore(os.path.join(CASA, "settings.json"))
    state._history = SemHistorico()
    sessao = AuthorizedSession(Credentials.from_authorized_user_info(json.loads(texto)))
    state._client = Client(Prod(), sessao, use_public_api=False, settings_store=state._settings_store)
    return state


def caderno(nome):
    # O pedido leva um número que sai do nome. Assim dá para perguntar depois se aquela máquina existe.
    return uuid.uuid5(uuid.NAMESPACE_URL, "orbita-colab/" + nome)


def achar(estado, nome):
    """A máquina que nasceu deste nome, se existir. É só uma consulta, nas formas em que o Órbita pede."""
    from colab_cli.client import Accelerator, Assignment, Shape, Variant
    formas = [(None, None, None)] + [(Variant.GPU, Accelerator(p), f) for p, f in
                                     (("L4", Shape.STANDARD), ("G4", Shape.STANDARD), ("A100", Shape.HIGH_RAM), ("A100", Shape.STANDARD))]
    for forma in formas:
        achado = estado.client._get_assignment(caderno(nome), *forma)
        if isinstance(achado, Assignment):
            return achado
    return None


def abertas(estado):
    """Endereços ligados na conta. Resposta vazia não é o mesmo que nenhuma máquina."""
    from colab_cli import client
    r = estado.client._issue_request(client.urljoin(estado.client.colab_domain, f"{client.TUN_ENDPOINT}/assignments"), schema=client.ListedAssignments)
    if r is None:
        raise Falha("rede")
    return {a.endpoint for a in r.assignments}


def aberta(estado, nome):
    s = estado.get_session(nome, ignore_missing_session=True)
    if s is None:
        raise Falha("sumiu")
    return s


def conta():
    return {"entrou": bool(guardado())}


def sair():
    from keyring.errors import PasswordDeleteError
    with contextlib.suppress(PasswordDeleteError):
        cofre().delete_password(COFRE, USUARIO)
    if guardado():
        raise Falha("cofre")
    return {"saiu": True}


def saldo():
    r = oficial().client.get_consumption_user_info()
    return {"saldo": r.paid_compute_units_balance, "por_hora": r.consumption_rate_hourly, "maquinas": r.assignments_count}


def ligar(nome, placa, forma="comum"):
    import requests
    from colab_cli.client import Accelerator, ColabRequestError, Shape, TooManyAssignmentsError, Variant, resolve_assign_shape
    from colab_cli.state import SessionState
    from colab_cli.utils import get_status_code
    os.environ.update(COLAB_CLI_ASSIGN_RETRIES="0", COLAB_CLI_REQUEST_TIMEOUT="300")
    estado, tipo = oficial(), Accelerator(placa)
    tamanho = resolve_assign_shape(tipo, high_mem=forma == "alta")
    motivo = None
    try:
        veio = estado.client.assign(caderno(nome), variant=Variant.GPU, accelerator=tipo, shape=tamanho)
    except TooManyAssignmentsError:
        motivo = "limite"
    except ColabRequestError as e:
        codigo = get_status_code(e)
        motivo = {400: "recusada", 401: "sem_permissao", 403: "sem_permissao"}.get(codigo, "sem_vaga" if codigo in (502, 503, 504) else "outro")
    except requests.exceptions.RequestException:
        motivo = "incerto"
    if motivo:
        # Um pedido que falhou na volta pode ter ligado a máquina assim mesmo.
        if motivo in ("sem_vaga", "incerto", "outro"):
            try:
                veio = achar(estado, nome)
            except Exception:
                raise Falha("incerto")
            if veio is None:
                raise Falha("rede" if motivo == "incerto" else motivo)
        else:
            raise Falha(motivo)
    acesso = veio.runtime_proxy_info
    estado.store.add(SessionState(name=nome, token=acesso.token, url=acesso.url, endpoint=veio.endpoint,
                                  token_expires_at=acesso.expires_at(), variant="GPU", accelerator=placa, machine_shape=Shape(tamanho).name))
    real = getattr(veio, "accelerator", None)
    if real is None:
        real = next((a.accelerator for a in estado.client.list_assignments() if a.endpoint == veio.endpoint), None)
    return {"ponto": veio.endpoint, "placa": real.value if real else ""}


def devolver(nome, ponto=""):
    """Só mexe na máquina deste nome. Só diz que devolveu depois de a lista do Google confirmar."""
    from colab_cli.commands import session
    estado = oficial()
    local = estado.store.get(nome)
    nossos = {p for p in (ponto, local.endpoint if local else "") if p}
    if not nossos:
        achado = achar(estado, nome)
        if achado:
            nossos.add(achado.endpoint)
    for p in nossos & abertas(estado):
        with contextlib.suppress(Exception):
            if local and local.endpoint == p:
                session._stopOne(nome, local)
            else:
                estado.client.unassign(p)
    for espera in (0, 2, 4):
        time.sleep(espera)
        if not nossos & abertas(estado):
            estado.store.remove(nome)
            return {"devolvida": True}
    return {"devolvida": False}


def viva(nome, ponto):
    return {"viva": ponto in abertas(oficial())}


def iniciar(nome, roteiro, modelo, segundos):
    from colab_cli.contents import ContentsClient
    from colab_cli.runtime import ColabRuntime
    estado = oficial()
    s = aberta(estado, nome)
    ContentsClient(s).upload(roteiro, "/content/orbita.py")

    def nucleo(numero):
        s.kernel_id = numero
        estado.store.add(s)

    def sessao(numero):
        s.session_id = numero
        estado.store.add(s)

    r = ColabRuntime(s.url, s.token, kernel_id=s.kernel_id, session_id=s.session_id, on_kernel_started=nucleo, on_session_started=sessao)
    codigo = (
        "import subprocess\n"
        f"for a in ([{modelo!r}], ['prazo', '{int(segundos)}']):\n"
        "    subprocess.Popen(['python', '/content/orbita.py', *a], stdout=open('/content/orbita-' + a[0] + '.log', 'w'),"
        " stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, start_new_session=True)\n"
        "print('orbita-lancado')"
    )
    try:
        saida = r.execute_code(codigo, timeout=90)
    finally:
        r.stop()
    if not any("orbita-lancado" in str(o.get("text", "")) for o in saida):
        raise Falha("roteiro")
    return {"iniciou": True}


def fase(nome):
    from colab_cli.contents import ContentsClient
    s = aberta(oficial(), nome)
    pasta = tempfile.mkdtemp(dir=CASA)
    try:
        alvo = os.path.join(pasta, "fase.json")
        try:
            ContentsClient(s).download("/content/orbita-fase.json", alvo)
        except FileNotFoundError:
            return {"fase": "motor"}
        with open(alvo, "rb") as f:
            dados = json.loads(f.read(4096))
        return {k: dados[k] for k in ("fase", "pct", "modelo", "contexto", "motivo") if k in dados}
    finally:
        shutil.rmtree(pasta, ignore_errors=True)


def programa(nome):
    do_windows = os.path.join(os.environ.get("SystemRoot", r"C:\Windows"), "System32", "OpenSSH", nome + ".exe")
    achado = do_windows if os.path.isfile(do_windows) else shutil.which(nome)
    if not achado:
        raise Falha("sem_ssh")
    return achado


def chave(arquivo):
    if not (os.path.isfile(arquivo) and os.path.isfile(arquivo + ".pub")):
        for velho in (arquivo, arquivo + ".pub"):
            with contextlib.suppress(FileNotFoundError):
                os.remove(velho)
        subprocess.run([programa("ssh-keygen"), "-q", "-t", "ed25519", "-N", "", "-C", "orbita", "-f", arquivo],
                       check=True, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=60, creationflags=SEM_JANELA)
    return {"chave": True}


def tunel(nome, porta, arquivo, modo="normal"):
    """Fica aberto até o ssh cair ou o Órbita fechar a entrada. Só escuta em 127.0.0.1."""
    s = aberta(oficial(), nome)
    if modo == "forcar":
        # Só cabe uma ligação por máquina. A que caiu pode continuar presa do outro lado.
        from colab_cli.commands import ssh
        ssh._killStaleSshd(s)
    barra = lambda p: p.replace("\\", "/").replace("%", "%%")
    python, ponte, pasta, segredo = (f'"{barra(p)}"' for p in (sys.executable, os.path.abspath(__file__), PASTA, arquivo))
    ligacao = f"{python} -I {ponte} {pasta} fio {nome} {segredo}"
    opcoes = ["BatchMode=yes", "IdentitiesOnly=yes", "IdentityAgent=none", "StrictHostKeyChecking=no", "UserKnownHostsFile=NUL", "LogLevel=ERROR",
              "ExitOnForwardFailure=yes", "ServerAliveInterval=20", "ServerAliveCountMax=3", "ConnectTimeout=60", "ProxyCommand=" + ligacao]
    # -F none: a configuração de ssh da pessoa não entra aqui.
    linha = [programa("ssh"), "-F", "none", "-N", "-i", arquivo, "-L", f"127.0.0.1:{int(porta)}:127.0.0.1:18080"]
    for o in opcoes:
        linha += ["-o", o]
    p = subprocess.Popen(linha + ["root@colab"], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=SEM_JANELA)

    def solta():
        with contextlib.suppress(Exception):
            while sys.stdin.buffer.read(1):
                pass
        p.kill()

    threading.Thread(target=solta, daemon=True).start()
    p.wait()
    return {"fechou": True}


def fio(nome, arquivo):
    """Chamado pelo ssh. A saída é a própria ligação, então nada mais é escrito nela."""
    from colab_cli.commands import ssh
    s = aberta(oficial(), nome)
    sys.stdout = sys.__stdout__
    ssh._run_proxy_bridge(s, arquivo, False)


def entrar():
    """Feito pela pessoa, no terminal. O código não é guardado e some da tela assim que é usado."""
    import webbrowser
    from importlib import resources
    from google_auth_oauthlib.flow import InstalledAppFlow
    from colab_cli import auth
    for saida in (sys.stdout, sys.stderr):
        saida.reconfigure(encoding="utf-8", errors="replace")
    config = json.loads(resources.files("colab_cli").joinpath("oauth_config.json").read_text())
    print("Login do Google, só com a permissão do Colab.")
    for _ in range(5):
        fluxo = InstalledAppFlow.from_client_config(config, PERMISSOES)
        fluxo.redirect_uri = auth.REMOTE_REDIRECT_URI
        link, _ = fluxo.authorization_url(prompt="consent", token_usage="remote")
        if webbrowser.open(link):
            print("\nAbri o Google no seu navegador. Escolha a conta e copie o código do fim.")
            print("Se não abriu, ou abriu na janela errada, use este endereço:\n\n" + link + "\n")
        else:
            print("\nAbra este endereço no navegador:\n\n" + link + "\n")
        codigo = None
        while not codigo:
            texto = re.sub(r"\s+", "", input("Cole o código aqui e aperte Enter: ")).replace("%2F", "/")
            codigo = re.search(r"4/[\w-]{20,}", texto)
            if not codigo:
                print("Isso não parece o código. Ele começa com 4/ e é comprido.")
        os.system("cls")
        try:
            fluxo.oauth2session.scope = None
            recebido = fluxo.fetch_token(code=codigo.group(0))
            fluxo.oauth2session.scope = recebido.get("scope")
        except Exception:
            print("O Google recusou esse código. Vou abrir de novo.")
            continue
        if "auth/colaboratory" not in str(recebido.get("scope")):
            print("Faltou marcar a permissão do Colab. Vou abrir de novo.")
            continue
        dados = json.loads(fluxo.credentials.to_json())
        # O cofre só aceita textos curtos. A parte que vence em uma hora é refeita sozinha.
        for campo in ("token", "expiry"):
            dados.pop(campo, None)
        try:
            cofre().set_password(COFRE, USUARIO, json.dumps(dados))
        except Exception:
            print("O Google aceitou, mas o cofre do Windows não guardou o login.")
            return 1
        print("Pronto. Login guardado no cofre do Windows.")
        return 0
    return 1


COMANDOS = {f.__name__: f for f in (conta, sair, saldo, ligar, devolver, viva, iniciar, fase, chave, tunel)}


def principal():
    os.makedirs(CASA, exist_ok=True)
    nome, resto = sys.argv[2], sys.argv[3:]
    if nome == "entrar":
        return entrar()
    # O programa oficial conversa na saída. Ela fica só para a resposta.
    sys.stdout = sys.stderr
    if nome == "fio":
        return fio(*resto)
    try:
        resposta = COMANDOS[nome](*resto)
    except Falha as e:
        resposta = {"erro": str(e)}
    except Exception as e:
        resposta = {"erro": classe(e)}
    sys.__stdout__.write(json.dumps(resposta) + "\n")
    sys.__stdout__.flush()
    return 1 if "erro" in resposta else 0


def classe(e):
    import requests
    from google.auth.exceptions import RefreshError, TransportError
    from colab_cli.utils import get_status_code
    if isinstance(e, RefreshError):
        return "sem_login"
    if isinstance(e, (TransportError, requests.exceptions.ConnectionError, requests.exceptions.Timeout)):
        return "rede"
    return "sem_permissao" if get_status_code(e) in (401, 403) else "outro"


if __name__ == "__main__":
    sys.exit(principal())
