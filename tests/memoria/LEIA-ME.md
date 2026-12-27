# Ensaio do ai-memory

Mostra quem recebe o trabalho de quem quando as CLIs abrem, usando os mesmos comandos de gancho que elas chamam. Nenhuma IA é aberta e nenhuma cota é gasta.

```powershell
node tests/memoria/ganchos.cjs
```

Precisa do Node 26 e do ai-memory instalado. Os resultados em `esperado.json` são da versão 3.7.7. Com outra versão, rode `--observar`, leia caso por caso e só então use `--gravar`. Outro executável: `ORBITA_AI_MEMORY`.

## Por que não alcança o servidor real

- Sobe um servidor próprio em `127.0.0.1`, numa porta livre, com dados na pasta temporária. Recusa a porta 49374 e a pasta de dados real antes de qualquer comando.
- Todo comando leva porta e pasta de dados explícitas. O ambiente é montado do zero, sem as variáveis `AI_MEMORY_*` de quem roda.
- A chave de acesso é gerada para o ensaio. O servidor real a recusaria.
- Antes dos casos, envia uma mensagem com o servidor separado desligado, vê que ela ficou na fila separada, liga o servidor e confere que ela chegou nele.
- A importação de históricos locais e o modelo de busca ficam desligados.
- No fim, encerra só o servidor que abriu e apaga as pastas, inclusive a de `C:\Users\Public`, que imita um projeto fora do perfil.

## Como ler

- `repasse`: a outra tarefa recebeu o que a anterior deixou, e ele foi consumido (`accepted`).
- `recuperação`: recebeu um resumo de uma conversa sem fim registrado. Nada é consumido.
- `dona`: o que a própria conversa recebe ao reabrir.
- `com a variável`: as sessões rodaram com `AI_MEMORY_AUTO_HANDOFF=off`.

## O que mostrou

- O repasse é da pasta, não da tarefa nem da IA. A primeira conversa nova leva, e a dona não o recebe ao reabrir.
- Projetos com marcador próprio não se misturam.
- Com a variável, Claude e Codex fecham sem deixar repasse e a gravação continua. Uma conversa aberta ou encerrada à força ainda aparece como recuperação.
- No Antigravity a variável piora: sem o repasse, que espera 10 minutos de silêncio, a recuperação aparece na hora. Por isso o Órbita não a usa nele.
- A variável não impede receber um repasse que já existia, como um feito à mão.
- Dentro da pasta do usuário, a subpasta herda o marcador de cima, mesmo com Git próprio. Fora dela, só dentro do mesmo Git.
- Sem marcador, duas pastas de mesmo nome caem no mesmo projeto. O repasse não passa de uma para a outra, mas a recuperação passa.
- `deliver_on_session_start = false` em `[handoff]` e `[recovery]` do marcador corta as duas entregas e mantém a gravação.
