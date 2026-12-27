<p align="center"><img src="imagens/capa.png" alt="Órbita. Claude, Codex e Antigravity trabalhando juntos, na mesma janela. App para Windows, feito em Rust." width="100%"></p>

<p align="center">
<a href="#o-que-ele-faz">O que ele faz</a> ·
<a href="#uma-ia-manda-as-outras-executam">Equipe</a> ·
<a href="#feito-para-proteger-as-suas-conversas">Proteção</a> ·
<a href="#como-começar">Como começar</a> ·
<a href="#google-colab-opcional">Colab</a> ·
<a href="#perguntas-rápidas">Perguntas</a> ·
<a href="#versões">Versões</a>
</p>

<p align="center"><a href="https://github.com/Ascentw/orbita/releases/latest"><b>Baixar para Windows</b></a></p>

> [!NOTE]
> **Projeto encerrado.** A 1.0.2 é a última versão. Ela funciona e o código fica aqui para quem quiser usar, estudar ou continuar, mas não há suporte nem atualizações previstas. Quando o Claude Code, o Codex ou o Antigravity mudarem, alguma parte pode parar de funcionar.

Você escolhe qual IA planeja, qual programa e qual revisa. Acompanha tudo lado a lado e troca quando quiser, sem explicar o projeto de novo.

<p align="center"><img src="imagens/grade.png" alt="Quatro sessões em paralelo: Claude Code, Codex e Antigravity na mesma tarefa, e outro projeto ao lado." width="100%"></p>

O Órbita usa o Claude Code, o Codex e o Antigravity que já estão no seu PC, com as suas contas e os seus planos. Ele não é mais uma IA: é a mesa onde as três trabalham juntas.

## O que ele faz

<table>
<tr>
<td width="56%"><img src="imagens/onde.png" alt="Tela Onde parei, com as tarefas de todos os projetos e o que falta em uma delas." width="100%"></td>
<td><h3>Abra e continue de onde parou</h3>As tarefas de todos os projetos em uma tela, com a IA responsável por cada uma. Quando falta algo, o botão leva direto até lá.</td>
</tr>
<tr>
<td><img src="imagens/tarefa.png" alt="Tela do projeto com a tarefa Filtro por período e uma conversa de cada IA." width="100%"></td>
<td><h3>Uma tarefa, três IAs</h3>As conversas do Claude, do Codex e do Antigravity ficam juntas na mesma tarefa. Um clique em <b>Retomar</b> volta para a conversa certa.</td>
</tr>
<tr>
<td><img src="imagens/passar.png" alt="Cartão para passar o trabalho a outra IA, com objetivo, decisões, resultado, testes, pendências e próximo passo." width="420"></td>
<td><h3>Troca de IA sem recomeçar</h3>Um cartão leva o objetivo, as decisões, os testes e o próximo passo. Você confere antes, e nada é enviado sozinho.</td>
</tr>
<tr>
<td><img src="imagens/mudancas.png" alt="Painel Mudanças, com as linhas alteradas e um comentário em uma delas." width="390"></td>
<td><h3>Veja o que mudou antes de aprovar</h3>O painel mostra cada linha que a IA alterou. Você comenta na linha, e o Órbita prepara o recado para ela corrigir.</td>
</tr>
<tr>
<td><img src="imagens/pendencias.png" alt="Lista do que espera por você, com a pergunta que a IA fez e um botão para ir até ela." width="100%"></td>
<td><h3>Você sabe quem está esperando</h3>A lista mostra qual IA chamou e o que ela perguntou. O botão <b>Ir</b> leva até a pergunta.</td>
</tr>
<tr>
<td><img src="imagens/cotas.png" alt="Saldo de 5 horas e da semana das três contas." width="420"></td>
<td><h3>As três cotas em um lugar</h3>Veja quanto resta em cada conta e quando renova. Se quiser, o Órbita avisa quando a cota deve ter voltado.</td>
</tr>
</table>

**Também tem:**

- Até seis terminais lado a lado, com até quatro por projeto
- Escolha de quais IAs podem abrir cada projeto
- Relatórios em HTML e Markdown abertos dentro do app
- Medição de tokens por etapa no Claude e no Codex
- Pausa automática depois de um número de tentativas
- Avisos do Windows quando uma IA chama ou termina

## Uma IA manda, as outras executam

<p align="center"><img src="imagens/mandante.png" alt="Rodada com o Claude como mandante, o Codex editando e o Antigravity esperando a próxima mensagem, que você revisa antes de enviar." width="100%"></p>

1. **Você escolhe** a IA que manda, uma ou duas que executam, e o objetivo.
2. **A mandante divide o trabalho** e escreve o pedido para cada uma.
3. **O Órbita leva a mensagem** e traz a resposta. Você confirma cada envio, ou deixa conversarem sozinhas até um limite.
4. **A mandante confere** o resultado. A aprovação final é sua.

- **Só uma edita por vez** na mesma pasta, e a mandante só lê.
- **Permissão é sua.** O app não responde às perguntas de permissão das IAs. Ele avisa e espera.
- **Na dúvida, para.** Se o app cair no meio, a rodada volta parada e nada é reenviado.

<table>
<tr>
<td width="56%"><img src="imagens/copias.png" alt="Lista de cópias separadas, com o botão Ver e trazer." width="420"></td>
<td><h3>Duas IAs editando ao mesmo tempo</h3>A segunda trabalha em uma cópia do projeto, separada pelo Git. Você vê o que entra antes de trazer. Se as duas mexeram no mesmo arquivo, o app avisa e não mistura.</td>
</tr>
<tr>
<td><img src="imagens/mapa.png" alt="Mapa da equipe com orquestrador, executor, revisor e a etapa de teste." width="100%"></td>
<td><h3>Você monta a equipe</h3>Você define quem planeja, quem executa e quem revisa, com o modelo e o esforço de cada um. O Órbita pode sugerir uma equipe e mostra o motivo, mas só muda se você aceitar. Se o teste falhar, o trabalho volta para o executor.</td>
</tr>
</table>

## Feito para proteger as suas conversas

<table>
<tr>
<td width="44%"><img src="imagens/backup.png" alt="Seção Backup das conversas, com a última cópia e os botões para fazer, conferir e restaurar em outra pasta."></td>
<td><h3>Backup cifrado das três IAs</h3>Conversas do Claude, do Codex e do Antigravity em uma pasta sua, só quando você pede. O app confere a cópia e restaura sempre em outra pasta, nunca por cima do que existe.</td>
</tr>
</table>

| Se acontecer isto | O Órbita faz isto |
|---|---|
| Você abre uma conversa antiga, que não nasceu nele | Continua em uma cópia. A original fica como estava. No Antigravity, que não faz cópias, ela segue protegida |
| Você fecha o app com uma IA trabalhando | Dá tempo para ela terminar de gravar |
| Duas IAs querem editar a mesma pasta | Só uma edita. A outra pode trabalhar em uma cópia separada |
| O app cai no meio de uma troca | Nada é reenviado. Você decide se continua |
| O cadastro do Órbita estraga | Oferece a cópia de segurança, e só restaura se você confirmar |
| O PC se perde | O backup foi feito para abrir em outro Windows, com o seu código de recuperação |

### O que fica no seu PC

- **Os seus arquivos não passam por nenhum servidor do Órbita.** Ele não tem servidor e não abre porta na rede.
- **As IAs continuam sendo as delas.** O que você escreve no Claude, no Codex e no Antigravity vai para cada empresa, como já ia sem o Órbita.
- **O cadastro é protegido pelo Windows**, com a sua conta.
- **Memória sem mistura.** Com o ai-memory ligado, uma sessão nova não recebe sozinha o recado deixado para outra.

## Como começar

**Você precisa de:** Windows de 64 bits com o WebView2, que já vem no Windows 11, e pelo menos uma das três IAs instalada e com login: [Claude Code](https://code.claude.com/docs), [Codex](https://developers.openai.com/codex) ou Antigravity. Para ver mudanças e usar cópias separadas, o projeto precisa ter Git.

1. Baixe o arquivo `.zip` em [Releases](https://github.com/Ascentw/orbita/releases/latest), extraia a pasta e abra o `Orbita.exe`. Ele não precisa de instalação. O Windows pode avisar que o app é desconhecido, porque ele não tem assinatura digital.
2. Clique em **Adicionar projeto** e escolha a pasta.
3. Em **IAs permitidas**, diga quem pode trabalhar nela. Antes disso, nenhuma sessão abre.
4. Escolha uma IA e comece em **Revisão**, em que ela só lê. Passe para **Edição** quando quiser que ela altere arquivos.
5. Em **Configurações**, ligue o **Backup das conversas** e guarde o código de recuperação fora do PC.

**Já usa uma versão anterior?** Feche a antiga e abra a nova. Os projetos, os atalhos e os nomes aparecem sozinhos. O cadastro antigo não é alterado, então dá para voltar.

O [guia completo](LEIA-ME.txt) explica cada tela e os limites de cada uma.

## Google Colab, opcional

Para quando a cota acaba ou para usar um modelo aberto. O Codex continua no seu PC, com os seus arquivos, e só o modelo roda em uma placa alugada do Google.

<p align="center"><img src="imagens/colab.png" alt="Seu computador ligado ao Google Colab, com placa e modelo à sua escolha. Medido na placa L4 com o gpt-oss-20b: projeto de exemplo corrigido e testado em 57 segundos, 78 tokens por segundo, 0% da cota da OpenAI e 0,27 crédito do Colab na rodada inteira." width="100%"></p>

| Placa | Memória | Modelo | 100 créditos | Resultado até agora |
|---|---|---|---|---|
| **L4** | 24 GB | **gpt‑oss‑20b** | ~36 h | **78 tokens por segundo, programando com o Codex** |
| L4 | 24 GB | Qwen3.8‑27B | ~36 h | 12 tokens por segundo. Corrigiu o mesmo projeto com o Codex em 3 minutos |
| A100 | 80 GB | gpt‑oss‑120b | ~8 h | Abriu e respondeu no Colab. Falta testar com o Codex |
| G4 | 96 GB | gpt‑oss‑120b | ~8 h | 226 tokens por segundo no Colab. Falta testar com o Codex |

- **Mostra o custo antes** e só liga com o seu clique. A placa é devolvida sozinha no fim.
- **Depende de vaga.** As placas maiores nem sempre estão livres. O app pode insistir por uma hora sem gastar nada.

> **Onde está hoje:** o login, o saldo e o preço foram conferidos no app com uma conta real. As medidas da tabela são de antes, por um roteiro separado. A primeira placa ligada pelo próprio app ainda está por fazer.

## Perguntas rápidas

<details><summary><b>Ele gasta mais cota?</b></summary><br>Abrir projetos, organizar conversas e ver mudanças não gasta. Cada mensagem que vai para uma IA gasta, como no terminal. Em uma rodada com mandante são várias mensagens, por isso existe o limite de envios.</details>

<details><summary><b>Preciso das três IAs?</b></summary><br>Não. Funciona com uma só. Com duas ou três você ganha a troca, a revisão cruzada e a rodada com mandante.</details>

<details><summary><b>Ele aprova alguma coisa por mim?</b></summary><br>Não. Confiança na pasta, permissões e login são respondidos por você, no terminal da própria IA.</details>

<details><summary><b>E as conversas que eu já tenho?</b></summary><br>As conversas do Claude entram por <b>Importar</b>, só como atalho, e as do Codex abrem pela lista dele. Todas ficam onde estão, e as antigas só continuam em cópia.</details>

<details><summary><b>Perdi o código de recuperação do backup. E agora?</b></summary><br>No mesmo Windows, o backup ainda abre. Em outro PC, sem o código, não abre. Por isso ele deve ficar guardado fora do computador.</details>

<details><summary><b>Funciona no Mac ou no Linux?</b></summary><br>Não. Ele foi feito para Windows.</details>

## Versões

Da 0.1 à 1.0 em quatro dias, entre 20 e 23 de dezembro de 2026.

| Versão | O que trouxe |
| --- | --- |
| **1.0.2** | O limite do Claude volta a ser lido quando a página `/usage` é comprida |
| **1.0.1** | A rodada cabe em uma linha e se abre quando a vez é sua. O botão diz para qual IA a mensagem vai |
| **1.0** | Uma IA manda e as outras executam, edição ao mesmo tempo, backup cifrado, conversas antigas protegidas e Colab no app |
| **0.9** | Onde parei, tarefa única, Mudanças, cópia de conversa, pendências e avisos |
| **0.8** | Equipe, repasse e cotas das três contas |

### Como a 1.0 foi testada

- 314 testes no núcleo e 29 roteiros de tela.
- 22 ensaios no app aberto, com queda no meio, edição ao mesmo tempo e volta para a versão anterior.
- 2 horas e meia seguidas abrindo e fechando sessões, 728 vezes, sem crescer na memória nem deixar processo sobrando.
- Um backup de 9 GB restaurado em outra pasta e comparado arquivo por arquivo.
- Rodadas completas com o Claude e o Antigravity de verdade, e um pedido executado pelo Codex.

**Ainda por provar:** um dia inteiro de uso real, a placa do Colab ligada pelo app, uma IA real escrevendo em uma cópia separada e o backup aberto em outro PC.

## Para quem vai mexer no código

O núcleo é em Rust e a tela é em JavaScript puro, sem framework, tudo dentro de um executável de 6 MB. O [DESENVOLVIMENTO.md](DESENVOLVIMENTO.md) explica como compilar, testar e onde fica cada parte.

## Licença

O código é aberto, na [licença MIT](LICENSE). Os componentes de outras pessoas mantêm as licenças delas, na pasta [Licencas](Licencas).

Projeto independente, sem ligação com a Anthropic, a OpenAI ou o Google. Claude, Codex, Antigravity e Colab são marcas dos seus donos.

---

<sub>As telas usam projetos e dados inventados. As medidas da L4 são de 22/12/2026, por um roteiro fora do app. As da A100 e da G4 são do início de dezembro, em um caderno do Colab. A referência de interação foi o Alethe.</sub>
