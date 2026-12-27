# Confere, sem rede e sem Colab, as escolhas do roteiro remoto. Rodar: python -I colab/testes.py
import importlib.util, os
aqui = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("remoto", os.path.join(aqui, "remoto.py"))
r = importlib.util.module_from_spec(spec); spec.loader.exec_module(r)
assert r.escolher("auto", 22.5) == ("gpt-oss-20b", 131072)
assert r.escolher("auto", 40) == ("gpt-oss-20b", 131072)
assert r.escolher("auto", 80) == ("gpt-oss-120b", 131072)
assert r.escolher("auto", 15) is None
assert r.escolher("qwen", 22.5) == ("qwen3.8-27b-q4", 32768)
assert r.escolher("qwen", 40) == ("qwen3.8-27b", 65536)
assert r.escolher("qwen", 95) == ("qwen3.8-27b", 131072)
assert all(len(o["revisao"]) == 40 for o in r.OPCOES.values()), "revisão sempre fixa"
erro = "{{- raise_exception('System message must be at the beginning.') }}"
assert r.ajustar("a" + erro + "b") == "a{{- '<|im_start|>system\\n' + content + '<|im_end|>\\n' }}b"
assert r.ajustar("sem o erro") is None and r.ajustar(erro + erro) is None
print("PASS remoto: modelo por placa, revisões fixas e molde ajustado")
