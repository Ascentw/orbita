<p align="center"><img src="imagens/capa.png" alt="Órbita. Claude, Codex and Antigravity working together, in a single window. Windows app, built in Rust." width="100%"></p>

<p align="center"><b>Three AIs, one window, no survivors.</b></p>

<p align="center">
<a href="#what-it-does">What it does</a> ·
<a href="#one-ai-leads-the-others-execute">Team</a> ·
<a href="#built-to-protect-your-conversations">Protection</a> ·
<a href="#getting-started">Getting started</a> ·
<a href="#google-colab-optional">Colab</a> ·
<a href="#quick-questions">Questions</a> ·
<a href="#versions">Versions</a>
</p>

<p align="center"><a href="https://github.com/Ascentw/orbita/releases/latest"><b>Download for Windows</b></a></p>

> [!NOTE]
> **This project has ended.** 1.0.2 is the last version. It works, and the code stays here for anyone who wants to use it, study it or carry it on, but there is no support and no updates are planned. When Claude Code, Codex or Antigravity change, parts of it may stop working.
>
> **The app itself is in Portuguese**, and so are the screenshots, the guide and the developer notes. Button names below come with a translation.

You choose which AI plans, which one codes and which one reviews. You follow everything side by side and switch whenever you want, without explaining the project all over again.

<p align="center"><img src="imagens/grade.png" alt="Four sessions in parallel: Claude Code, Codex and Antigravity on the same task, and another project next to them." width="100%"></p>

Órbita uses the Claude Code, Codex and Antigravity already installed on your PC, with your own accounts and plans. It is not one more AI: it is the desk where the three of them work together.

## What it does

<table>
<tr>
<td width="56%"><img src="imagens/onde.png" alt="The Where I left off screen, with the tasks of every project and what is missing in one of them." width="100%"></td>
<td><h3>Open it and pick up where you left off</h3>The tasks of every project on one screen, each with the AI in charge of it. When something is missing, the button takes you straight to it.</td>
</tr>
<tr>
<td><img src="imagens/tarefa.png" alt="Project screen with a task called Filter by period and one conversation from each AI." width="100%"></td>
<td><h3>One task, three AIs</h3>The Claude, Codex and Antigravity conversations stay together under the same task. One click on <b>Retomar</b> (Resume) takes you back to the right one.</td>
</tr>
<tr>
<td><img src="imagens/passar.png" alt="Card for handing the work to another AI, with goal, decisions, result, tests, open items and next step." width="420"></td>
<td><h3>Switch AIs without starting over</h3>A card carries the goal, the decisions, the tests and the next step. You check it first, and nothing is sent on its own.</td>
</tr>
<tr>
<td><img src="imagens/mudancas.png" alt="Changes panel, with the edited lines and a comment on one of them." width="390"></td>
<td><h3>See what changed before you approve</h3>The panel shows every line the AI touched. You comment on a line, and Órbita prepares the message asking for the fix.</td>
</tr>
<tr>
<td><img src="imagens/pendencias.png" alt="List of what is waiting for you, with the question the AI asked and a button to go to it." width="100%"></td>
<td><h3>You know who is waiting</h3>The list shows which AI called you and what it asked. The <b>Ir</b> (Go) button takes you to the question.</td>
</tr>
<tr>
<td><img src="imagens/cotas.png" alt="Remaining 5-hour and weekly quota for the three accounts." width="420"></td>
<td><h3>All three quotas in one place</h3>See how much is left in each account and when it renews. If you want, Órbita lets you know when the quota should be back.</td>
</tr>
</table>

**It also has:**

- Up to six terminals side by side, up to four per project
- A choice of which AIs may open each project
- HTML and Markdown reports opened inside the app
- Token counts per step for Claude and Codex
- Automatic pause after a set number of attempts
- Windows notifications when an AI calls you or finishes

## One AI leads, the others execute

<p align="center"><img src="imagens/mandante.png" alt="A round with Claude leading, Codex editing and Antigravity waiting for the next message, which you review before sending." width="100%"></p>

1. **You choose** the AI that leads, one or two that execute, and the goal.
2. **The lead splits the work** and writes the request for each one.
3. **Órbita delivers the message** and brings back the answer. You confirm each one, or let them talk on their own up to a limit.
4. **The lead checks** the result. The final approval is yours.

- **Only one edits at a time** in the same folder, and the lead only reads.
- **Permission is yours.** The app never answers the AIs' permission prompts. It lets you know and waits.
- **When in doubt, it stops.** If the app crashes midway, the round comes back paused and nothing is sent again.

<table>
<tr>
<td width="56%"><img src="imagens/copias.png" alt="List of separate copies, with a button to view them and bring the changes in." width="420"></td>
<td><h3>Two AIs editing at once</h3>The second one works on a copy of the project, kept apart by Git. You see what goes in before bringing it over. If both touched the same file, the app warns you and does not merge.</td>
</tr>
<tr>
<td><img src="imagens/mapa.png" alt="Team map with orchestrator, executor, reviewer and the test step." width="100%"></td>
<td><h3>You build the team</h3>You decide who plans, who executes and who reviews, with the model and effort of each one. Órbita can suggest a team and shows why, but nothing changes unless you accept. If the test fails, the work goes back to the executor.</td>
</tr>
</table>

## Built to protect your conversations

<table>
<tr>
<td width="44%"><img src="imagens/backup.png" alt="Conversation backup section, with the latest copy and buttons to create, check and restore it into another folder."></td>
<td><h3>Encrypted backup for all three AIs</h3>Claude, Codex and Antigravity conversations in a folder of yours, only when you ask. The app checks the copy and always restores into another folder, never on top of what is already there.</td>
</tr>
</table>

| If this happens | Órbita does this |
|---|---|
| You open an old conversation that did not start in it | Continues in a copy. The original stays as it was. In Antigravity, which cannot make copies, it stays protected |
| You close the app while an AI is working | Gives it time to finish saving |
| Two AIs want to edit the same folder | Only one edits. The other can work on a separate copy |
| The app crashes in the middle of an exchange | Nothing is sent again. You decide whether to continue |
| Órbita's own records get corrupted | Offers the safety copy, and only restores it if you confirm |
| The PC is lost | The backup was made to open on another Windows PC, with your recovery code |

### What stays on your PC

- **Your files never go through an Órbita server.** It has no server and opens no network port.
- **The AIs are still their own.** What you type into Claude, Codex and Antigravity goes to each company, just as it did without Órbita.
- **Its records are protected by Windows**, under your account.
- **No mixed-up memory.** With ai-memory on, a new session does not automatically receive a note left for another one.

## Getting started

**You need:** 64-bit Windows with WebView2, which comes with Windows 11, and at least one of the three AIs installed and signed in: [Claude Code](https://code.claude.com/docs), [Codex](https://developers.openai.com/codex) or Antigravity. To see changes and use separate copies, the project must use Git.

1. Download the `.zip` file from [Releases](https://github.com/Ascentw/orbita/releases/latest), extract the folder and open `Orbita.exe`. There is nothing to install. Windows may warn you that the app is unknown, because it is not digitally signed.
2. Click **Adicionar projeto** (Add project) and choose the folder.
3. Under **IAs permitidas** (Allowed AIs), say who may work in it. Until you do, no session opens.
4. Choose an AI and start in **Revisão** (Review), where it only reads. Switch to **Edição** (Edit) when you want it to change files.
5. In **Configurações** (Settings), turn on **Backup das conversas** (Conversation backup) and keep the recovery code somewhere outside the PC.

**Coming from an earlier version?** Close the old one and open the new one. Projects, shortcuts and names show up on their own. The old records are not changed, so you can go back.

The [full guide](LEIA-ME.txt), in Portuguese, explains every screen and its limits.

## Google Colab, optional

For when the quota runs out, or to use an open model. Codex stays on your PC, with your files, and only the model runs on a GPU rented from Google.

<p align="center"><img src="imagens/colab.png" alt="Your computer linked to Google Colab, with the GPU and model of your choice. Measured on an L4 with gpt-oss-20b: sample project fixed and tested in 57 seconds, 78 tokens per second, 0% of the OpenAI quota and 0.27 Colab credits for the whole run." width="100%"></p>

| GPU | Memory | Model | 100 credits | Result so far |
|---|---|---|---|---|
| **L4** | 24 GB | **gpt‑oss‑20b** | ~36 h | **78 tokens per second, coding with Codex** |
| L4 | 24 GB | Qwen3.8‑27B | ~36 h | 12 tokens per second. Fixed the same project with Codex in 3 minutes |
| A100 | 80 GB | gpt‑oss‑120b | ~8 h | Loaded and answered on Colab. Not tested with Codex yet |
| G4 | 96 GB | gpt‑oss‑120b | ~8 h | 226 tokens per second on Colab. Not tested with Codex yet |

- **Shows the cost first** and only starts when you click. The GPU is released on its own at the end.
- **Depends on availability.** The larger GPUs are not always free. The app can keep trying for an hour without spending anything.

> **Where it stands:** sign-in, balance and price were checked in the app with a real account. The measurements in the table came earlier, from a separate script. The first GPU started by the app itself is still to be done.

## Quick questions

<details><summary><b>Does it use more quota?</b></summary><br>Opening projects, organizing conversations and viewing changes costs nothing. Every message sent to an AI counts, just like in the terminal. A round with a lead takes several messages, which is why there is a limit.</details>

<details><summary><b>Do I need all three AIs?</b></summary><br>No. It works with just one. With two or three you get switching, cross-review and rounds with a lead.</details>

<details><summary><b>Does it approve anything for me?</b></summary><br>No. Folder trust, permissions and sign-in are answered by you, in each AI's own terminal.</details>

<details><summary><b>What about the conversations I already have?</b></summary><br>Claude conversations come in through <b>Importar</b> (Import), only as shortcuts, and Codex ones open from its own list. They all stay where they are, and old ones only continue in a copy.</details>

<details><summary><b>I lost the backup recovery code. Now what?</b></summary><br>On the same Windows, the backup still opens. On another PC, without the code, it does not. That is why the code should be kept outside the computer.</details>

<details><summary><b>Does it run on Mac or Linux?</b></summary><br>No. It was made for Windows.</details>

## Versions

From 0.1 to 1.0 in four days, between December 20 and 23, 2026.

| Version | What it brought |
| --- | --- |
| **1.0.2** | Claude's limit is read again when the `/usage` page is long |
| **1.0.1** | A round fits on one line and opens up when it is your turn. The button says which AI the message goes to |
| **1.0** | One AI leads and the others execute, simultaneous editing, encrypted backup, protected old conversations and Colab in the app |
| **0.9** | Where I left off, single task, Changes, conversation copy, pending items and notifications |
| **0.8** | Team, handoff and quotas for the three accounts |

### How 1.0 was tested

- 314 core tests and 29 screen scripts.
- 22 rehearsals in the running app, including a crash midway, simultaneous editing and going back to the previous version.
- Two and a half hours straight of opening and closing sessions, 728 times, with no memory growth and no leftover processes.
- A 9 GB backup restored into another folder and compared file by file.
- Full rounds with the real Claude and Antigravity, and one request executed by Codex.

**Still unproven:** a full day of real use, a Colab GPU started by the app, a real AI writing in a separate copy, and the backup opened on another PC.

## If you want to touch the code

The core is in Rust and the interface is plain JavaScript, with no framework, all inside a 6 MB executable. [DESENVOLVIMENTO.md](DESENVOLVIMENTO.md), in Portuguese, explains how to build it, how to test it and where each part lives.

## License

The code is open, under the [MIT license](LICENSE). Third-party components keep their own licenses, in the [Licencas](Licencas) folder.

Independent project, not affiliated with Anthropic, OpenAI or Google. Claude, Codex, Antigravity and Colab are trademarks of their owners.

---

<sub>The screenshots use made-up projects and data. The L4 measurements are from December 22, 2026, taken with a script outside the app. The A100 and G4 ones are from early December, in a Colab notebook. The interaction reference was Alethe.</sub>
