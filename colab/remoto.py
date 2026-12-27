# Roda na máquina do Colab, enviado pelo Órbita. Uso: python orbita.py auto|qwen, ou prazo SEGUNDOS.
# O motor só escuta em 127.0.0.1 da própria máquina. O PC chega nele pela ligação oficial do Colab.
import glob, hashlib, json, os, subprocess, sys, tarfile, threading, time, urllib.request

VERSAO = "b12774"
BASE = f"https://github.com/ggml-org/llama.cpp/releases/download/{VERSAO}/"
PACOTES = {
    f"llama-{VERSAO}-bin-ubuntu-cuda-12.8-x64.tar.gz": "0b21de91989e04e7cca05a320b1c075046ce427b59256ba51038df61e52bd5fe",
    f"cudart-llama-{VERSAO}-bin-ubuntu-cuda-12.8-x64.tar.gz": "b8fd3ce0bf1a3f437bcd2b2df81e635828d58f3c9f0606faddbe813d56589590",
}
MOLDE = "https://huggingface.co/Qwen/Qwen3.8-27B/raw/37561816e66b5b9153b1b64c10968c18c1e6f4a0/chat_template.jinja"
RACIOCINIO = ["--chat-template-kwargs", json.dumps({"reasoning_effort": "medium"})]
QWEN = "04022f64f79dd60cc01a1916a0021683f6bf5a06"
OPCOES = {
    "gpt-oss-120b": dict(repo="ggml-org/gpt-oss-120b-GGUF", arquivo="gpt-oss-120b-MXFP4.gguf", tamanho=63387346208,
                         revisao="f59990363fbbb67f01bce03e5e7bf0929e3e320b", contexto=131072, extra=RACIOCINIO),
    "gpt-oss-20b": dict(repo="ggml-org/gpt-oss-20b-GGUF", arquivo="gpt-oss-20b-MXFP4.gguf", tamanho=12109566624,
                        revisao="41e8a94d15d62070b36cf4553a0250717ecf46b8", contexto=131072, extra=RACIOCINIO),
    # Conversa de 131072 pede uns 8,6 GB além do modelo.
    "qwen3.8-27b": dict(repo="ggml-org/Qwen3.8-27B-GGUF", arquivo="Qwen3.8-27B-Q8_0.gguf", tamanho=28595758336,
                        revisao=QWEN, contexto=131072, extra=[], molde=True),
    # 19,4 GB mais 2,1 GB de conversa cabem nos 22,5 da L4, sem sobra para mais contexto.
    "qwen3.8-27b-q4": dict(repo="ggml-org/Qwen3.8-27B-GGUF", arquivo="Qwen3.8-27B-Q4_K_M.gguf", tamanho=19403678976,
                           revisao=QWEN, contexto=32768, extra=[], molde=True),
}
inicio = time.time()


def escolher(pedido, gigas):
    """Modelo e contexto que cabem nesta placa, ou nada."""
    if pedido == "qwen":
        if gigas >= 60: return "qwen3.8-27b", 131072
        if gigas >= 38: return "qwen3.8-27b", 65536
        return ("qwen3.8-27b-q4", 32768) if gigas >= 21 else None
    if gigas >= 75: return "gpt-oss-120b", 131072
    return ("gpt-oss-20b", 131072) if gigas >= 20 else None


def ajustar(molde):
    """O Codex manda mais de uma instrução de sistema, e o molde do Qwen dá erro. Ela vira outra instrução."""
    erro = "{{- raise_exception('System message must be at the beginning.') }}"
    if molde.count(erro) != 1:
        return None
    return molde.replace(erro, "{{- '<|im_start|>system\\n' + content + '<|im_end|>\\n' }}")


def diz(fase, **mais):
    print(f"[{time.time() - inicio:6.0f} s] {fase} {mais}", flush=True)
    with open("/content/orbita-fase.novo", "w") as f:
        json.dump({"fase": fase, **mais}, f)
    os.replace("/content/orbita-fase.novo", "/content/orbita-fase.json")


def para(motivo):
    diz("falhou", motivo=motivo)
    sys.exit(3)


def prazo(segundos):
    # Reserva para o PC que desligou com a placa ligada: a máquina pede a própria devolução.
    time.sleep(segundos)
    from google.colab import runtime
    runtime.unassign()


def principal(pedido):
    os.environ.update(HF_HUB_DISABLE_TELEMETRY="1", DO_NOT_TRACK="1")
    diz("motor")
    subprocess.run(["pkill", "-x", "llama-server"])
    r = subprocess.run(["nvidia-smi", "--query-gpu=memory.total", "--format=csv,noheader,nounits"], capture_output=True, text=True)
    try:
        gigas = float(r.stdout.split()[0]) / 1024
    except (IndexError, ValueError):
        para("sem_placa")
    achado = escolher(pedido, gigas)
    if not achado:
        para("placa_pequena")
    nome, contexto = achado
    o = OPCOES[nome]
    escolha = dict(modelo=nome, contexto=contexto)
    pasta = "/content/orbita-motor"
    os.makedirs(pasta, exist_ok=True)
    try:
        for pacote, soma in PACOTES.items():
            destino = os.path.join(pasta, pacote)
            urllib.request.urlretrieve(BASE + pacote, destino)
            with open(destino, "rb") as f:
                if hashlib.file_digest(f, "sha256").hexdigest() != soma:
                    para("soma")
            with tarfile.open(destino) as t:
                t.extractall(pasta, filter="data")
    except OSError:
        para("download")
    servidor = next(p for p in glob.glob(pasta + "/**/llama-server", recursive=True) if os.path.isfile(p))
    os.chmod(servidor, 0o755)
    env = dict(os.environ)
    bibliotecas = sorted({os.path.dirname(p) for p in glob.glob(pasta + "/**/*.so*", recursive=True)})
    env["LD_LIBRARY_PATH"] = ":".join(bibliotecas + ["/usr/lib64-nvidia", env.get("LD_LIBRARY_PATH", "")])
    # Sem a pasta da placa no caminho, o motor cai para o processador sem avisar.
    r = subprocess.run([servidor, "--list-devices"], capture_output=True, text=True, env=env, timeout=300)
    if "CUDA" not in r.stdout + r.stderr:
        para("motor_sem_placa")
    extra = list(o["extra"])
    if o.get("molde"):
        try:
            molde = ajustar(urllib.request.urlopen(MOLDE, timeout=60).read().decode())
        except OSError:
            para("download")
        if not molde:
            para("molde")
        with open("/content/orbita-molde.jinja", "w") as f:
            f.write(molde)
        extra += ["--chat-template-file", "/content/orbita-molde.jinja"]
    modelos, fim = "/content/orbita-modelo", threading.Event()

    def acompanha():
        while not fim.wait(4):
            feito = 0
            for p in glob.glob(modelos + "/**/*", recursive=True, include_hidden=True):
                try:
                    feito = max(feito, os.stat(p).st_blocks * 512 if os.path.isfile(p) else 0)
                except OSError:
                    pass
            diz("baixando", pct=min(99, int(feito * 100 / o["tamanho"])), **escolha)

    diz("baixando", pct=0, **escolha)
    fio = threading.Thread(target=acompanha, daemon=True)
    fio.start()
    from huggingface_hub import hf_hub_download
    modelo = None
    for tentativa in range(4):
        try:
            modelo = hf_hub_download(repo_id=o["repo"], filename=o["arquivo"], revision=o["revisao"], local_dir=modelos, token=False)
            break
        except Exception as e:
            print(type(e).__name__, flush=True)
            time.sleep(15)
    fim.set()
    fio.join()
    if not modelo or os.path.getsize(modelo) != o["tamanho"]:
        para("download")
    diz("carregando", **escolha)
    registro = open("/content/orbita-motor.log", "w")
    p = subprocess.Popen([servidor, "-m", modelo, "--host", "127.0.0.1", "--port", "18080", "-c", str(contexto), "-np", "1",
                          "--jinja", "--no-webui", "--offline", "-ngl", "all", *extra], stdout=registro, stderr=subprocess.STDOUT, env=env)
    while True:
        if p.poll() is not None:
            para("motor_fechou")
        try:
            if urllib.request.urlopen("http://127.0.0.1:18080/health", timeout=5).status == 200: break
        except OSError:
            time.sleep(2)
    r = subprocess.run(["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"], capture_output=True, text=True)
    if float(r.stdout.strip() or 0) * 1.049 < o["tamanho"] / 1e6 * 0.8:
        p.kill()
        para("motor_sem_placa")
    diz("pronto", **escolha)
    p.wait()
    para("motor_fechou")


if __name__ == "__main__":
    if sys.argv[1] == "prazo":
        prazo(int(sys.argv[2]))
    else:
        try:
            principal(sys.argv[1])
        except Exception as e:
            print(type(e).__name__, e, flush=True)
            para("outro")
