# Confere a ponte com o google-colab-cli de verdade e um Google de mentira. Nada sai do PC.
# Rode com o Python do ambiente do Colab: <ambiente>\Scripts\python.exe -I colab\testes_ponte.py
import base64, io, json, os, re, shutil, sys, tempfile
from contextlib import redirect_stdout, redirect_stderr
from types import SimpleNamespace
from urllib.parse import parse_qs, urlparse

pasta = tempfile.mkdtemp()
os.makedirs(os.path.join(pasta, "casa"))
sys.argv = ["ponte.py", pasta]
fonte = os.path.join(os.path.dirname(os.path.abspath(__file__)), "ponte.py")
ponte = {"__name__": "ponte", "__file__": fonte}
exec(compile(open(fonte, encoding="utf-8").read(), fonte, "exec"), ponte)
ponte["time"].sleep = lambda _: None
credencial = {"refresh_token": "falso", "client_id": "falso", "client_secret": "falso"}
ponte["guardado"] = lambda: json.dumps(credencial)


class Google:
    """Lista de máquinas, pedido de placa e arquivos, como o Colab responde."""

    def __init__(self, **modo):
        self.modo, self.maquinas, self.arquivos, self.desligou = modo, {}, {}, []
        self.liga("maquina-da-pessoa", "caderno-dela")

    def liga(self, ponto, nbh, placa="L4"):
        self.maquinas[ponto] = {"nbh": nbh, "accelerator": placa, "endpoint": ponto, "variant": 1, "machineShape": 0,
                                "runtimeProxyInfo": {"token": "segredo-do-proxy", "tokenExpiresInSeconds": 3600, "url": "https://proxy.invalid"}}
        return self.maquinas[ponto]

    def request(self, metodo, url, params=None, headers=None, **resto):
        u = urlparse(url)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        codigo, corpo = self.responde(metodo, u.path, q, resto)
        texto = "" if corpo is None else json.dumps(corpo)
        import requests
        r = requests.Response()
        r.status_code, r._content, r.reason, r.url = codigo, texto.encode(), "falso", url
        r.request = SimpleNamespace(headers={}, url=url, method=metodo)
        return r

    def responde(self, metodo, caminho, q, resto):
        if caminho.endswith("/ccu-info"):
            return 200, {"currentBalance": 599.5, "consumptionRateHourly": 2.73 * (len(self.maquinas) - 1), "assignmentsCount": len(self.maquinas)}
        if caminho.endswith("/assignments"):
            return 200, None if self.modo.get("vazia") else {"assignments": list(self.maquinas.values())}
        if "/unassign/" in caminho:
            ponto = caminho.rsplit("/", 1)[1]
            if metodo == "POST":
                self.desligou.append(ponto)
                if not self.modo.get("presa"):
                    self.maquinas.pop(ponto, None)
            return 200, {"token": "x"}
        if caminho.endswith("/assign"):
            minha = next((m for m in self.maquinas.values() if m["nbh"] == q["nbh"]), None)
            if minha and self.modo.get("estrita") and q.get("accelerator") != minha["accelerator"]:
                minha = None
            if minha:
                return 200, minha
            if metodo == "GET":
                return 200, {"acc": "", "nbh": q["nbh"], "token": "x", "variant": q.get("variant", "DEFAULT")}
            if self.modo.get("liga_calada"):
                self.liga("gpu-nossa", q["nbh"], q["accelerator"])
            if self.modo.get("codigo"):
                return self.modo["codigo"], None
            return 200, self.liga("gpu-nossa", q["nbh"], q["accelerator"])
        raise AssertionError("pedido inesperado: " + metodo + " " + caminho)


def chama(google, *args):
    """Do mesmo jeito que o Órbita: uma linha de JSON, e nada além dela."""
    import google.auth.transport.requests as transporte
    transporte.AuthorizedSession.request = lambda self, metodo, url, **k: google.request(metodo, url, **k)
    from colab_cli.common import state
    state._sessions = None
    saida, erros = io.StringIO(), io.StringIO()
    velhas = sys.argv, sys.stdout, sys.__stdout__
    sys.argv, sys.__stdout__ = ["ponte.py", pasta, *args], saida
    try:
        with redirect_stdout(io.StringIO()), redirect_stderr(erros):
            ponte["principal"]()
    finally:
        sys.argv, sys.stdout, sys.__stdout__ = velhas
    linhas = saida.getvalue().splitlines()
    assert len(linhas) == 1, linhas
    assert "segredo" not in linhas[0] and "falso" not in linhas[0]
    return json.loads(linhas[0])


def igual(a, b):
    assert a == b, f"{a} != {b}"


try:
    g = Google()
    igual(chama(g, "saldo"), {"saldo": 599.5, "por_hora": 0.0, "maquinas": 1})
    igual(chama(g, "ligar", "orbita-1", "L4", "comum"), {"ponto": "gpu-nossa", "placa": "L4"})
    igual(chama(g, "viva", "orbita-1", "gpu-nossa"), {"viva": True})
    igual(chama(g, "devolver", "orbita-1", "gpu-nossa"), {"devolvida": True})
    igual(g.desligou, ["gpu-nossa"])
    igual(chama(g, "devolver", "orbita-1", "gpu-nossa"), {"devolvida": True})
    igual(chama(g, "viva", "orbita-1", "gpu-nossa"), {"viva": False})
    igual(chama(g, "tunel", "orbita-1", "18099", "x", "normal"), {"erro": "sumiu"})
    igual(g.desligou, ["gpu-nossa"])
    igual(list(g.maquinas), ["maquina-da-pessoa"])

    for codigo, motivo in ((400, "recusada"), (403, "sem_permissao"), (412, "limite"), (503, "sem_vaga"), (500, "outro")):
        g = Google(codigo=codigo)
        igual(chama(g, "ligar", "orbita-2", "G4", "comum"), {"erro": motivo})
        igual(g.desligou, [])
    # O Google disse que falhou, mas ligou. A placa tem de aparecer, e não ficar gastando escondida.
    g = Google(codigo=503, liga_calada=True)
    igual(chama(g, "ligar", "orbita-3", "A100", "alta"), {"ponto": "gpu-nossa", "placa": "A100"})
    # O Órbita caiu no meio do pedido: o vigia só sabe o nome.
    for estrita in (False, True):
        g = Google(estrita=estrita)
        g.liga("gpu-orfa", ponte["oficial"]() and __import__("colab_cli.client", fromlist=["x"]).uuid_to_web_safe_base64(ponte["caderno"]("orbita-4")), "G4")
        igual(chama(g, "devolver", "orbita-4"), {"devolvida": True})
        igual(g.desligou, ["gpu-orfa"])
        igual(list(g.maquinas), ["maquina-da-pessoa"])
    g = Google(presa=True)
    chama(g, "ligar", "orbita-5", "L4", "comum")
    igual(chama(g, "devolver", "orbita-5", "gpu-nossa"), {"devolvida": False})
    g.modo = {"vazia": True}
    igual(chama(g, "devolver", "orbita-5", "gpu-nossa"), {"erro": "rede"})
    print("PASS ponte: saldo, ligar, recusas, pedido perdido e devolucao so da propria placa")
finally:
    shutil.rmtree(pasta, ignore_errors=True)
