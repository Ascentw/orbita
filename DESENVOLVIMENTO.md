# Órbita

Painel de projetos para Windows x64. O núcleo em Rust abre processos das CLIs instaladas pelo usuário com o diretório escolhido, sem passar pelo interpretador de comandos. [Guia de uso e limitações](LEIA-ME.txt).

## Continuidade do projeto

O objetivo é trocar entre Codex, Claude Code e Antigravity mantendo a tarefa, com contexto curto e revisão humana. A tela inicial continua simples. A equipe, a grade e os relatórios são opcionais. Use a pasta Exemplos e dados fictícios para validar.

**1.0.2.** Mantenha as instalações anteriores separadas. Rodadas com mandante passaram com Claude Code e Antigravity reais, com edição e com queda do app no meio. Com o Codex real, o pedido foi entregue e executado, e a cópia de conversa não alterou a original. Falta o uso prolongado e uma rodada paga no Colab pelo app.

A aplicação compilada fica em `dist/Orbita/Orbita.exe`. Execute `cargo test --release --locked` e rode com Node os testes `cartao`, `estrategia`, `interface`, `grupos` e `fluxos` em `tests/*.cjs`. As instruções de compilação independente estão abaixo.

## Versão 1.0.2

### Edições diária e Beta

- `.\empacotar.ps1` gera `dist/Orbita/Orbita.exe`. Com `-Beta`, gera `dist/OrbitaBeta/OrbitaBeta.exe` e inclui [BETA.txt](BETA.txt). Em `%USERPROFILE%\AppData\Local`, a diária usa `OrbitaDesktop` e a Beta usa `OrbitaBeta`. O primeiro cadastro da Beta começa vazio. As contas, históricos das CLIs e pastas de trabalho podem ser os mesmos.
- Com a diária aberta, a Beta aceita sessões em **Revisão**. Para editar pela Beta, feche a diária, mesmo em projetos diferentes. Na mesma sessão do Windows, a primeira edição na Beta reserva a trava usada pelas versões diárias anteriores. A última sessão de edição a libera ao encerrar. A trava não controla programas externos nem mudanças de permissão dentro das CLIs.
- **Avisos do Windows** começam desligados. Ative em Configurações para permitir que o Windows mostre a IA e o evento, sem projeto ou conversa. Isso pode ficar visível em tela compartilhada. O Windows pode ocultar o aviso, inclusive no modo Não incomodar. A barra de tarefas pode sinalizar à parte. O lembrete de cota usa o horário informado pela CLI, sem consultar o saldo automaticamente. Confira o saldo em **Cotas**.

### Cadastro da edição diária

- Feche a versão anterior. A 1.0 usa o mesmo cadastro v10 da RC2 à RC4. Sem ele, procura o v9 da RC1, depois o v8 da 0.8 e as versões mais antigas. Ela salva em `projetos-v10.dat` e `projetos-v10.bak`, protegidos pelo Windows, sem alterar os originais. Se encontrar um cadastro danificado, só permite restaurar uma cópia válida daquela mesma versão, com confirmação.
- Para voltar à RC1, feche a 1.0 e abra a instalação da RC1. Ela usa o v9. A 0.8 usa o v8 e não aplica a trava de IAs. Os cadastros não sincronizam alterações. Não renomeie o v10 para v9, pois a RC1 pode descartar os limites e os resultados vistos no terminal. As versões continuam compartilhando os arquivos dos projetos. As candidatas da 0.9 também compartilham as permissões de IAs e o histórico de trocas.
- Links do terminal passam por `web_link` em src/main.rs. A pessoa vê o endereço inteiro e confirma. Só abre http e https, sem usuário embutido, e a página do app continua sem poder abrir janelas.
- No menu do projeto, escolha **IAs permitidas**. A trava controla a abertura de sessões e a inserção de rascunhos pelo Órbita. Não isola a pasta. Confira também permissões, memória herdada e hooks da CLI antes de abrir. Em Configurações, o sino do Claude é opcional e começa desligado.
- Em **Passar**, o cartão separa o histórico da instrução nova. Revise o texto e use **Voltar** para conferir o destino. Mesmo sem Enter, uma letra pode confirmar uma permissão por atalho. Só marque a caixa quando o campo de mensagem estiver vazio e livre de pedidos de confirmação.
- O cartão da última passagem fica só na memória, por pasta e tarefa, já filtrado. **Mandar só o que mudou** aparece apenas para a sessão que recebeu um cartão sem edição na conferência, e vem marcado apenas depois de uma confirmação da pessoa. Enter sozinho libera a pergunta sobre o avanço, mas não prova envio.
- O registro local `trocas-v1.dat` mede o preparo até a inserção, sem o texto do repasse. Avaliar o avanço é opcional. Compare dez trocas avaliadas com dez referências avaliadas nas CLIs, pareadas por direção e com tarefas equivalentes.
- A contagem do Claude incorpora subagentes quando possível. Leituras parciais ficam fora das medianas. Medição ausente não vale zero.
- O veredito é manual. Ao salvá-lo, o app calcula uma impressão de nomes, tamanhos e datas, sem ler conteúdo nem guardar os nomes no relatório. Ignora pastas como `node_modules`, `target` e `dist`. Acima de 20 mil arquivos a comparação fica indisponível. Essa referência não comprova integridade. Se a impressão mudar, **Arquivos recentes** mostra até cinco nomes relativos com data posterior ao veredito. São pistas. Exclusões e arquivos com datas preservadas podem ficar de fora.
- A avaliação de uso fica gravada na tentativa. As opções após encerrar a tarefa são **Aproveitado**, **Em parte** ou **Descartado**. É opcional, pode ser revisto e não muda o veredito do teste.

### Tarefa do projeto (em revisão)

- Cada pasta pode ter uma tarefa com até 24 conversas do Claude Code, do Codex e do Antigravity. Uma delas é a responsável. `tarefas-v1.dat`, protegido pelo Windows, guarda o nome, as datas, o modo e o número de cada conversa. Nenhum texto dela.
- **Retomar** abre a mesma conversa pela própria CLI (`claude --resume`, `codex resume`, `agy --conversation`), em revisão, salvo se você escolher edição. Passa pela mesma trava de IAs, pelo limite de terminais e pela edição única. Se o registro não estiver no lugar esperado, o app avisa e não abre outra conversa.
- **Passar** continua revisável e sem Enter. Se a origem está na tarefa, o destino entra nela e pode assumir a responsabilidade quando o texto é inserido.
- Incluir uma sessão nova na tarefa mostra o número da conversa na linha de estado do Codex e do Antigravity. A medição de uso continua à parte.
- Limites: trocar de conversa dentro da CLI (`/clear`, `/new`) mantém na tarefa a primeira. O registro do Antigravity não informa a pasta, então ali vale só o vínculo salvo. Sessão do Codex ou do Antigravity aberta fora da tarefa e incluída depois pode ficar sem número. Nesse caso, **Histórico** permite escolher uma conversa no Codex em revisão.

### Continuar numa cópia (em revisão)

- `tasks::copy_args` usa o comando da própria CLI: `claude --resume … --fork-session` e `codex fork …`, conferidos na ajuda de cada uma. O `agy` não tem equivalente, e o app recusa.
- `Origin` guarda, em cada conversa da tarefa, de qual ela é cópia e se pode retomar com um clique. Um arquivo antigo não diz, e aí vale o lado seguro: pergunta. Uma versão anterior que regrave o arquivo perde só essa marca.
- **Proteger conversas originais** vem ligada (`open_originals` ausente ou falso no cadastro). `src/opening.rs` monta todo comando de abertura e recusa a original. `gate` confere o comando pronto, venha de onde vier. Modo revisão não libera.
- `Board::born` diz o que nasceu no Órbita, pela lista `born` de `tarefas-v1.dat`. A marca `direct` não basta, porque também cobre quem escolheu a original uma vez. De arquivo antigo só contam a cópia do Claude e a conversa do Codex aberta uma única vez e criada naquela hora. As outras passam a abrir como cópia.
- Os menus das CLIs abrem com `claude --resume --fork-session` e `codex fork`. No menu do Claude o app não sabe qual foi escolhida, então não há conferência depois.
- Aberta a cópia de uma protegida, o app olha a cada segundo o tamanho e a data do registro da original, sem ler o conteúdo. Se mudar, ou se o Codex seguir por 5 segundos sem mostrar um número novo, a sessão é encerrada.
- A cópia nunca vira responsável sozinha nem toma o número da original.

### Backup das conversas (em revisão)

- Em Configurações, só por clique. `src/backup/scope.rs` tem a lista do que entra: registros do Claude Code (com títulos, subagentes, resultados e notas por projeto), do Codex e do Antigravity e os `*.dat` do Órbita. O resto fica de fora e é contado. A mesma lista vale na restauração.
- As pastas das CLIs são abertas só para leitura, sem seguir atalho. Conversa em uso entra até a última linha inteira.
- O formato está no topo de `src/backup.rs`, e a cifra no de `src/vault.rs`: AES-256-GCM do Windows, em blocos, com a chave embrulhada pelo DPAPI e por um código de recuperação. O código aparece uma vez e não é gravado.
- Um ponto só aparece depois de tudo gravado, reaberto e comparado. O que já existia no cofre também é conferido a cada backup, e o que estragou é gravado de novo. Nada é apagado sozinho, então o cofre só cresce.
- A restauração vai para pasta nova ou vazia e relê cada arquivo. Em outro Windows, os `*.dat` são protegidos de novo com a conta de lá.
- Não provado: perfil real, disco cheio de verdade, queda de energia e outro PC. O caminho `conversations` do Antigravity não foi conferido na CLI real.

### Onde parei (em revisão)

- `web/home.js` junta as tarefas de todos os projetos só com o que o app já tem na memória. Não lê conversa, pasta nem saldo. Abre sozinha apenas na partida do app, se houver tarefa e nenhum terminal aberto.
- A próxima ação usa a mesma regra do projeto. Sem sinal, a linha fica sem ação.

### Equipe com evidência (em revisão)

- `strategy.propose` devolve a escolhida e todas as que ficaram de fora, com o filtro e o motivo. A ordem é: IAs permitidas, CLI e modelo, saldo, necessidade da tarefa e histórico local. Os três primeiros barram e os dois últimos só ordenam.
- `strategy.versus` compara os executores do perfil atual e da sugestão no mesmo projeto e tipo de tarefa. Com menos de 3 tarefas testadas de um dos lados não há vencedor. Diferença de até uma tarefa na amostra menor, ou menor que 20% na mediana, é empate.
- Tentativa travada ou interrompida fica com quem a fez. O descarte conta a tarefa inteira. Leitura parcial aparece como parcial e fica fora das medianas.
- Uma leitura nova de cota refaz a sugestão, mas não troca a equipe escolhida.

### Pendências e provas de teste (em revisão)

- **Pendências**, no rodapé, lista cada sessão com o que foi provado: a CLI chamou, falhou, terminou ou só teve saída. O resto aparece como estado desconhecido. **Ir** volta à linha do terminal em que a CLI chamou, enquanto ela estiver no histórico da tela. Um chamado visto e não respondido continua na lista até você teclar naquele terminal. A pergunta fica só na memória do app.
- Em **Registrar teste**, o app procura nos terminais abertos do projeto o resumo impresso por cargo, pytest, Jest, Vitest, dotnet, Maven, Mocha, node --test e Playwright. Você escolhe qual vale, ou nenhum. O relatório separa o informado, o visto no terminal e a sua revisão, e avisa quando os números não batem. São guardados só os números e a IA daquele terminal.
- Uma IA pode escrever uma linha igual à da ferramenta, então ver não prova que o teste rodou. Resultado visto com falha impede a aprovação, mas pode acompanhar um pedido de ajuste.

### Limites da tarefa assistida (em revisão)

- Ao sugerir a equipe, escolha depois de quantas tentativas o app para e pergunta: 4, 8, 12 ou sem teto. O padrão é 8. Tentativa bloqueada ou interrompida também conta. O teto fica na tarefa, vale no lado do app e sobrevive ao fechamento.
- No teto, o mapa mostra **Liberar mais 2 tentativas**, o relatório e **Encerrar sem aprovar**. Registrar o teste continua livre. Nada é encerrado ou aberto sozinho.
- Repetir uma etapa pede confirmação quando a cota está baixa (menos de 20%), desconhecida ou vencida (leitura com mais de 15 minutos). A primeira vez de cada etapa segue direto. Essa pausa é da tela.

Os testes de tela novos são ajustes, politica, roadmap, trocas, atencao, tarefas, pendencias, provas, limites, foco, cota, continuidade, proxima, mudancas, onde, copia, copias, equipe, mandante, backup e colab, com os mesmos pré-requisitos de tests/interface.cjs.

Os ensaios em tests/app abrem o executável de verdade com perfil próprio, projetos inventados e CLIs de mentira. Feche as duas edições antes dos ensaios de edição. Para testar a Beta, defina também `$env:ORBITA_BETA = "1"` no processo do ensaio e aponte `ORBITA_EXE` para o executável Beta. O ensaio `chats` compara byte a byte as pastas das três CLIs antes e depois. O ensaio `volta` troca uma versão antiga pela nova e retorna. Ele usa a edição diária e o executável anterior em `ORBITA_ANTIGA`. O ensaio `longo` repete horas de uso e mede memória, processos e travas. Ele exige um executável compilado com outro nome de trava em src/edition.rs, para não ocupar o Órbita em uso, e a duração em `MINUTOS`.

```powershell
$env:ORBITA_EXE = "$PWD\dist\Orbita\Orbita.exe"
node tests/app/destino.cjs
node tests/app/quedas.cjs
node tests/app/repasse.cjs
node tests/app/medicao.cjs
node tests/app/versao.cjs
node tests/app/tarefas.cjs
node tests/app/pendencias.cjs
node tests/app/limites.cjs
node tests/app/encerrada.cjs
node tests/app/cota.cjs
node tests/app/aviso.cjs
node tests/app/chats.cjs
node tests/app/link.cjs
node tests/app/mudancas.cjs
node tests/app/continuidade.cjs
node tests/app/copia.cjs
node tests/app/fechar.cjs
node tests/app/backup.cjs
node tests/app/copias.cjs
node tests/app/mandante.cjs
node tests/app/colab.cjs
```

## Modelo no Colab

O app liga uma placa do Google Colab na conta da pessoa, abre o Codex com um modelo aberto rodando nela e devolve a placa.

- `src/colab.rs` cuida da vida da placa e da tela. `src/colab_tools.rs` cria o ambiente em `Colab\ambiente`, na pasta de dados, e chama a ponte. `src/colab_watch.rs` é o vigia: o próprio executável com `--orbita-colab-vigia`, que devolve a placa se o Órbita sumir ou travar.
- `colab/ponte.py` fala com o google-colab-cli 0.8.1 e responde uma linha de JSON. `colab/remoto.py` roda na placa. Os dois vão dentro do executável.
- Nada é pedido ao Google sem `ligada.json` gravado e o vigia de pé. O registro só some com a devolução confirmada ou quando a pessoa diz que desligou pelo site.
- Ao trocar a versão do google-colab-cli, rode `<ambiente>\Scripts\python.exe -I colab\testes_ponte.py`. A ponte usa funções internas dele. `python -I colab\testes.py` confere as escolhas do roteiro remoto.
- `tests/app/colab.cjs` usa Python e Codex de mentira. `tests/app/colab_real.cjs` **liga uma L4 de verdade e gasta créditos**, com teto de 20 minutos, e só roda com `COLAB_GASTAR=sim`.

## Memória das CLIs

O ensaio `node tests/memoria/ganchos.cjs` chama os ganchos do ai-memory num servidor separado e mostra quem recebe o trabalho de quem. Não abre janela nem IA. Leia [tests/memoria/LEIA-ME.md](tests/memoria/LEIA-ME.md) antes de mudar algo aqui. As sessões do Claude e do Codex recebem `AI_MEMORY_AUTO_HANDOFF=off` só no processo filho, salvo se a variável já existir. O AGY fica de fora porque nele a mistura piora.

Encerrar uma sessão ou fechar a janela avisa a CLI pelo terminal e espera até 3,5 segundos, para o fim da conversa ficar registrado. Quem não sair é derrubado, e a janela fecha em até 4 segundos. A trava de edição só abre quando não sobra processo. As paradas de segurança continuam imediatas.

## Versão 0.8

- A migração de projetos-v7.dat para projetos-v8.dat conserva os arquivos anteriores e muda a escolha explícita do Opus 5.5 para 5.6 no Claude Code. A etapa vinculada só muda depois do registro da tentativa. AGY mantém o próprio catálogo.
- Recuperação manual por etapa. O vínculo de processo é volátil. Uma interrupção explícita preserva o papel, o modelo anterior e a ausência de contagem. O seletor nativo de histórico abre em revisão sem associação automática.
- Os repasses recebem um número de pedido. O comando draft_input exige uma sessão existente, projeto, agente e modo correspondentes e uma linha de até 1.800 unidades UTF-16. A confirmação da fila local não comprova recebimento pelo provedor. A entrada livre do terminal continua separada.
- A grade mostra o foco. A trava entre sessões de edição compara os caminhos lógicos e resolvidos. O escopo são sessões que o Órbita abriu em edição.

## Versão 0.7

- O novo cadastro projetos-v7.dat preserva v6. O arquivo local de atalhos reside nos nós de organização e sobrevive à atualização do Claude. A prévia de repasse em src/excerpt.rs lê até 2 MiB do fim de um único JSONL vinculado, sob ação explícita. Seleciona somente texto recente da conversa e ignora ferramentas e blocos de raciocínio. O filtro no cliente é parcial. A revisão humana e o envio manual continuam essenciais.
- src/bridge.rs associa a sessão iniciada pelo mapa. O Claude recebe um UUID. O Codex mostra o identificador no rodapé e o leitor verifica data, cabeçalho e pasta. O AGY usa um comando temporário de status que devolve apenas o identificador por memória compartilhada. Sem mudanças de configuração global. O comando é omitido em caminhos incompatíveis. Alterações de conversa e formatos de terceiros podem invalidar a associação. A leitura é assistência de uso e não deve determinar faturamento ou autorizações.
- src/counts.rs calcula o delta sobre a posição inicial do registro quando há reutilização do terminal. O relatório guarda o total por tentativa, a entrada incluindo cache, a saída e os tokens lidos de cache. A origem automática exige o recibo da consulta do processo. A seleção de tokens e correções manuais permanecem disponíveis. Os testes usam cenários artificiais, incluindo respostas repetidas e contadores inconsistentes.
- O Órbita não instala nem controla plugins de memória. Mantenha o escopo da CLI explícito. O modo de planejamento não equivale a uma garantia de isolamento.
- Na primeira abertura da 0.7, inclusive ao migrar, a telemetria opcional do Codex é bloqueada por padrão via argumentos da sessão. O catálogo v7 preserva a escolha posterior. Esse controle é independente do treinamento na conta e de integrações como ai-memory.
- O cadastro v7 mantém um espelho local .bak protegido pelo mesmo DPAPI. Arquivos temporários já protegidos são sincronizados antes da substituição. O principal válido tem precedência. Recuperação exige confirmação e pode perder a última alteração se o espelho estiver defasado. O teste de interrupção encerra dez processos de teste entre as gravações, sem simular dano físico ou perda do perfil.

## Versão 0.6

- O cadastro protegido projetos-v6.dat preserva os anteriores. Cada projeto pode ter uma tarefa assistida em curso. src/runs.rs verifica o vínculo com o processo, grava tentativas e resultados declarados e impede aprovação sem confirmação e testes aprovados. O histórico local de até 30 tarefas por projeto guarda tipo, horários, papéis, configurações e medições. Não persiste a descrição da tarefa.
- web/strategy.js propõe a equipe por tipo de tarefa, CLIs disponíveis, saldos e aprovação inicial em entregas semelhantes. As regras são locais e determinísticas. web/assist.js mantém a prévia, o registro manual e os relatórios. Tokens ausentes nunca viram gasto zero. A taxa de aprovação pode influenciar a escolha a partir de três tarefas testadas. O tempo e os tokens servem para comparação.
- src/claude.rs atualiza os metadados dos vínculos existentes sem abrir transcrições ou remover ausentes. A árvore oculta arquivadas e preserva seus descendentes ativos. A consulta de cota verifica a pasta vazia e separa as ações de selecionar e confirmar a confiança. Uma tela inesperada mantém a confirmação indisponível.
- Execute também `node tests/estrategia.cjs`. Os testes de interface simulam as respostas da CLI. A inspiração para os relatórios veio do [Alethe](https://github.com/Kc1t/alethe-orchestrate-skill). A implementação é própria e não instala a skill.

## Compilar no Windows

O ambiente de referência usa Rust estável 1.100.1 (x86_64-pc-windows-gnu), um ambiente MinGW-w64 com binutils no PATH e WebView2 instalado. A primeira compilação pode precisar de acesso ao crates.io. O arquivo Cargo.lock fixa as versões.

Execute na raiz do código, no PowerShell.

```powershell
cargo build --release --locked
cargo test --release --locked
```

Em compilações GNU, copie WebView2Loader.dll x64 do pacote webview2-com-sys 0.38.2 para a pasta do executável. O script abaixo faz isso, valida a assinatura da DLL e grava em `dist/Orbita`. Use uma pasta de saída nova. O script reaproveita a pasta se ela existir e pode deixar arquivos de outra versão.

```powershell
.\empacotar.ps1
```

Para repetir a checagem opcional das CLIs instaladas com perfis temporários, execute `cargo test --release --locked -- --include-ignored`. Esse teste executa --help nos binários detectados e valida a leitura das opções de telemetria com `codex features list`. Confira se as instalações são confiáveis.

O teste visual opcional em `tests/interface.cjs` usa o Chrome do Windows, Node e `playwright-core` 1.56.1. Com essas ferramentas disponíveis, rode `node tests/interface.cjs`. Os dados usados nesse teste são fictícios e as capturas ficam em `tests/capturas/`, fora do pacote e do Git.

## Componentes

- web/attention.js mostra quem chamou e volta à linha do chamado. web/evidence.js reconhece resumos de teste no terminal.
- src/tasks.rs guarda a tarefa de cada pasta, seus vínculos e o responsável. web/tasks.js mostra o cartão e a lista.
- web/card.js guarda o cartão de continuidade na memória e separa preparado, inserido, enviado e avançou. Ensaios: tests/continuidade.cjs e tests/app/continuidade.cjs.
- web/next.js escolhe no máximo uma próxima ação por tarefa, só do que o app viu. Ensaio: tests/proxima.cjs.
- src/changes.rs lê o que mudou desde a última versão salva no Git, sem escrever no projeto nem rodar gancho, filtro ou comparador do repositório. web/changes.js mostra, guarda comentários na memória e prepara o rascunho. Ensaios: tests/mudancas.cjs e tests/app/mudancas.cjs.
- src/backup.rs copia, confere e restaura as conversas. src/vault.rs cuida da cifra e das chaves, e web/backup.js, da seção em Configurações. Ensaios: tests/backup.cjs e tests/app/backup.cjs.
- src/copies.rs confere o projeto e cria a cópia separada com git worktree, em `OrbitaCopias` no perfil (`OrbitaBetaCopias` na Beta). src/copies_bring.rs traz as mudanças, tudo ou nada, com diário em `.git\orbita-troca` para desfazer uma queda na abertura seguinte. src/copies_leave.rs retira. src/copies_app.rs liga isso às sessões e tem `can_host` e `host` para quem delega. A trava de edição vale por pasta, então cada cópia tem a sua. O conflito é por arquivo, não por linha. web/copies.js é a tela. Ensaios: tests/copias.cjs e tests/app/copias.cjs.
- src/orders.rs guarda o combinado, a leitura estrita dos blocos e o estado da rodada com mandante. src/orders_read.rs lê a última resposta no registro da CLI. src/orders_app.rs abre as sessões pelo start de sempre, grava o envio antes de escrever no terminal e decide em order_turn quem pode editar. web/orders.js mostra a faixa e só libera o envio com o campo de mensagem vazio. Um caminho novo precisa manter: código novo por mensagem, nada reenviado, rodada parada ao reabrir e nenhum texto em disco (rodada-v1.dat). Ensaios: tests/mandante.cjs e tests/app/mandante.cjs.
- src/groups.rs gerencia os grupos virtuais e a importação de um nível por vez. O painel recebe índices autorizados por uma seleção de pasta local.
- src/privacy.rs verifica o estado declarado da telemetria global quando o usuário abre Privacidade. Retorna indicadores de estado. As opções de treinamento em contas remotas dependem do provedor.
- tests/grupos.cjs complementa o teste de interface com importação, grupos, busca e controles de privacidade. Execute com Node e o mesmo playwright-core.
- src/main.rs cria a janela Tao, serve os recursos incorporados pelo protocolo interno do Wry, restringe navegações e valida comandos da interface. Não há porta HTTP em escuta.
- src/pty.rs usa ConPTY e Windows Job Objects para manter sessões independentes e encerrar os processos associados. Leitura e escrita usam threads separadas.
- src/store.rs implementa a lista de executáveis, a validação de caminhos, a trava de edição e a proteção do cadastro com DPAPI.
- web/ contém HTML, JS, CSS, ilustração SVG, ícones Lucide 0.468.0, xterm.js 6.0.0 e addon-fit 0.11.0. Os recursos são incorporados ao compilar. Não é preciso usar npm.
- icon.o contém apenas a seção de recurso .rsrc do ícone Windows, compilada de icon.rc e orbita.ico. O build.rs vincula esse recurso. icon.rgba fornece o ícone da janela em 64 × 64.
- Licencas/ contém avisos de terceiros. A pasta de distribuição não inclui CLIs, diretórios de usuário ou dados de sessão.

A referência de interação foi o Alethe. O projeto usa implementação própria e não depende do V.I.S.I.O.N. ou do Alethe.

## Versão 0.3

- src/claude.rs lê metadados do Claude Desktop por seleção explícita de pasta. A prévia pode conter títulos pessoais. Não registre seu conteúdo em logs. Os identificadores usados pela CLI são validados no backend.
- src/team.rs guarda a etapa e as atribuições locais. web/team.js mostra as decisões e a grade entre projetos. web/pass.js oferece repasses manuais com prévia e sem Enter.
- web/reports.js usa um quadro sandbox sem scripts e uma lista de elementos de apresentação. src/privacy.rs limita o tamanho dos documentos e valida os arquivos locais. Exemplos contém dados fictícios.
- src/usage.rs consulta o AGY sob demanda em diretório independente do projeto e repassa apenas cotas conhecidas e horários. O formato da CLI pode mudar.
- tests/fluxos.cjs usa os mesmos pré-requisitos de interface, com sessões e cotas simuladas e a política de conteúdo do executável. Execute com node tests/fluxos.cjs. O teste não faz login nem inicia conversas.
- O cadastro projetos-v3.dat é independente dos anteriores. O Órbita não publica nem sincroniza esse arquivo.

## Versão 0.4

- src/library.rs mantém a organização local em projetos-v4.dat. Os identificadores e as pastas que a CLI usa para retomar continuam em src/claude.rs. A leitura prioriza v4, v3, v2 e v1 nessa ordem. Uma falha ao decifrar o cadastro mais recente interrompe a abertura.
- web/library.js mostra grupos, fixação por nível, edição de título, mudanças de posição e seleção em lote. O backend recusa ciclos, destinos ausentes e movimentações profundas demais antes de salvar a cópia do cadastro. Conversas e grupos movidos carregam seus descendentes.
- As consultas de cota são independentes e manuais. O Codex usa account/rateLimits/read em stdio, e o AGY usa usage --json. Só campos reconhecidos seguem para a tela. O Claude Code usa /usage em um ConPTY dedicado e limitado, com diretório vazio e confirmação de confiança pelo usuário. O front-end interpreta a tela com xterm.js. A alternativa manual lê a tela do terminal ativo do Claude apenas a pedido. Os formatos podem mudar.
- Quando uma consulta mostra exatamente 0% com horário válido, o botão Cotas avisa que ele deve ter voltado, um minuto depois da hora. Se 5 horas e semana zeraram, vale o último horário. Uma leitura parcial preserva os outros limites. Para o limite semanal do Claude é preciso dia e hora. Nada é consultado sozinho: o clique confere. O horário do Claude vem do texto da tela; se não for reconhecido, a tela de Cotas diz que não haverá aviso. A espera fica só na memória e se perde ao fechar o app.
- Com o Órbita fora da vista, um aviso do Windows diz qual IA chamou, terminou ou deve ter a cota de volta, sem projeto nem conversa. O clique volta à sessão, ou confere a cota. O último aviso substitui o anterior, e o ícone ao lado do relógio some quando a janela volta à frente. Desliga em Configurações. Com o Não incomodar ligado, o Windows guarda o aviso só na central.
- Os testes de Rust cobrem migração, vínculo com o histórico, movimentações, leitura de contadores e validação da pasta vazia. tests/fluxos.cjs usa respostas simuladas para exercitar também isolamento de erros, confirmação, cancelamento, descarte de respostas antigas e leitura do terminal ativo. Não aceite confiança em nome do usuário.
- Referências em https://learn.chatgpt.com/docs/app-server e https://code.claude.com/docs/en/commands.

## Versão 0.5

- O cadastro protegido pelo Windows agora é projetos-v5.dat. A leitura tenta primeiro a versão nova e depois os cadastros anteriores, sem sobrescrever os originais. Os testes de migração simulam grupos, favoritos e projetos distintos.
- src/models.rs define as combinações de provedor, modelo e esforço aceitas pelo processo. O catálogo é local e fixo. Para alterar um ID, confira também web/team.js, as opções de esforço, a sintaxe da CLI instalada e os testes. Os perfis são sugestões editáveis. Cada etapa é manual e as opções solicitadas podem ter restrições de conta.
- web/team.js e web/pass.js mantêm a escolha do modelo ao transferir um rascunho para outro papel. O mapa pode mostrar as últimas cotas consultadas por até 15 minutos. O seletor de histórico do Codex usa resume em leitura na pasta do projeto. O Órbita não escolhe a conversa nem envia o rascunho.
- web/library.js usa a comparação numérica de pt-BR para ordenar os irmãos em cada nível. A árvore preserva as posições manuais. A ordenação das sessões abertas é independente por projeto.
- Referências de configuração das CLIs em [Codex](https://learn.chatgpt.com/docs/config-file/config-reference), [Claude Code](https://code.claude.com/docs/en/model-config) e [Antigravity](https://antigravity.google/docs/cli/reference/). A inspiração para perfis por tarefa veio da [demonstração do Alethe](https://www.youtube.com/watch?v=ujW-e6w3NQA&t=810s).
