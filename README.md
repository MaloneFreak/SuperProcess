<p align="center">
  <img src="public/favicon.svg" width="72" alt="">
</p>
<h1 align="center">SuperProcess</h1>
<p align="center">
  Turn meeting transcripts and existing diagrams into clean BPMN 2.0 process maps<br>
  and AI-written reports on cost, compliance, auditability, risk and more.
</p>
<p align="center">
  <a href="README.pt-BR.md">Português</a>
</p>

![The result: a BPMN diagram, and the same process told step by step](docs/screenshots/result.png)

## What it does

**Start from a ready-made process.** Purchasing, sales, hiring, bills to pay, late payments and complaints come with the app. Each one asks four questions, already answered with what is most common, and the steps change as you answer. This needs no AI.

**Or show how it works today:**

1. **You add material.** A transcript of the meeting where people explained how the work is done (`.vtt`, `.srt`, `.txt`, `.docx`, `.pdf`, speech-to-text `.json`), an existing diagram (`.vsdx`, `.bpmn`, `.drawio`), or both.
2. **An AI maps the process.** It reads everything, reconstructs the process as it runs today and writes it as a BPMN 2.0 model: lanes, tasks, gateways, events, external parties and message flows, with the systems, documents, durations and pain points mentioned for each step.
3. **SuperProcess checks and draws it.** The model is checked against 25 BPMN rules, compared rule by rule with what was said in the meeting, corrected where needed, and laid out automatically with swimlanes and orthogonal flows.
4. **You read it as steps.** Next to the map, the process is told in numbered sentences: who does what, what happens when the answer is no, and where it ends. Click a step to find it on the map, or print the steps for the team.
5. **You settle what is missing and correct what is wrong.** A list says in plain words what the map does not answer yet, such as a step where the work stops or a question the meeting left open. Click a step to change what is done, who does it and where it leads, to add a step or a question that is missing, or to delete one. The map is laid out again by itself, and every correction can be undone. This needs no AI and no knowledge of BPMN. Or write what is wrong in your own words, or answer one of the questions the meeting left open: the AI works out the correction, you compare the map before and after, and it changes only if you accept.
6. **You save it** as Visio, BPMN 2.0, draw.io, SVG, PNG or PDF.
7. **You ask what you want to find out.** Where you can spend less, where the work gets stuck, what can go wrong, who does what, a guide for training someone new, and 13 more themes, or your own question. The AI writes a report on each, in everyday words, saved as Word, PDF, HTML or Markdown.

| | |
|---|---|
| ![Start screen](docs/screenshots/home.png) | ![Reports being written in parallel](docs/screenshots/reports-progress.png) |
| ![A report](docs/screenshots/report.png) | ![Dark mode with the list of what is still missing](docs/screenshots/result-dark.png) |

## Use it

**In the browser.** Nothing to install. Once GitHub Pages is enabled for this repository (see [Deploying](#deploying)), the app is served at `https://malonefreak.github.io/SuperProcess/`. It can be installed from the browser's address bar as an app that also works offline.

**As a desktop app.** Download the installer or the portable version for Windows, macOS or Linux from the [Releases](../../releases) page, when a release has been published. The desktop app connects to local AI servers without any extra configuration.

**From source.**

```bash
git clone https://github.com/MaloneFreak/SuperProcess.git
```

```bash
cd SuperProcess && npm install
```

```bash
npm run dev
```

On first run, SuperProcess asks for a language and guides you to a free AI: it says what Google does with the material, opens the page where you get a key, checks the key you paste and picks the model. Confidential meetings have a way of their own, to paid Gemini or an AI on your computer. You can also choose any other AI, or skip this and start from a ready-made process or the built-in sample.

## Choosing an AI

SuperProcess has no server of its own. Your files go from your device straight to the AI you choose.

### Cloud

| Provider | Notes |
|---|---|
| **Anthropic Claude** (recommended) | `claude-opus-5-5` by default; Fable 5.2, Sonnet 5.5 and Haiku 5.5 can be selected. Uses structured output, adaptive thinking and prompt caching: when several reports are generated, the sources are sent once and read from the cache by the others. |
| **Google Gemini** (free tier) | Flash-Lite by default, which the free tier includes with a daily limit. **On the free tier, Google uses what you send to improve its products and human reviewers may read it**, so do not send confidential or personal information; with billing active on the key's project it is not used that way. In the European Economic Area, Switzerland and the United Kingdom, Google's [terms](https://ai.google.dev/gemini-api/terms) only allow the paid tier. |
| OpenAI, OpenRouter | The model list is read from your account. |
| Any OpenAI-compatible endpoint | Give its address and, if needed, a key. |

You need an API key from the provider. Apart from free tiers, usage is billed by them.

### Local (private, free)

Install [Ollama](https://ollama.com/download) and SuperProcess will detect it, list the models you have and download new ones for you, with progress. LM Studio works through its local server.

A starting point by available memory (any model in your Ollama library can be used):

| Memory | Models |
|---|---|
| 8 GB | `qwen3:4b`, `gemma3:4b` |
| 16 GB | `qwen3:8b`, `gemma3:12b`, `qwen3:14b` |
| 24–32 GB | `gpt-oss:20b`, `gemma3:27b`, `qwen3:32b` |

Bigger models map processes more accurately and write better reports. Long transcripts that do not fit a local model's context window are condensed into process notes first, part by part, for the map as well as for the reports; nothing is cut silently. Use a context window of 16,384 tokens or more when your computer can take it: with 8,192 the map of a long meeting is compared with it part by part, which takes longer and finds the rules that are missing, but not every rule that is wrong. An approval drawn after the step it allows, such as a payment, is looked for in a check of its own and moved in front of that step, whatever the window.

The answers of the AI are kept on your computer until the analysis is finished, and can be used for up to a day; older ones are deleted the next time the app is opened. If it fails or the page is reloaded, starting it again with the same material and settings goes on from where it stopped.

> Short of memory for a bigger window? Ollama can store the context in about half the space, with a very small loss of precision: set the environment variables `OLLAMA_FLASH_ATTENTION=1` and `OLLAMA_KV_CACHE_TYPE=q8_0` and restart it ([Ollama FAQ](https://docs.ollama.com/faq)). The model itself takes as much memory as before.

> Using the web app with Ollama? Ollama only answers sites it trusts. Set the environment variable `OLLAMA_ORIGINS` to the address of the site (for example `https://malonefreak.github.io`) and restart Ollama. The desktop app does not need this.

## Files

| Input | Formats |
|---|---|
| Transcripts | WebVTT (Teams, Zoom, Meet), SubRip, plain text, Markdown, JSON from Whisper, WhisperX, AssemblyAI, Deepgram and AWS Transcribe |
| Documents | Word (`.docx`), PDF (with a text layer), HTML |
| Diagrams | Visio (`.vsdx`, `.vsdm`), BPMN 2.0 (`.bpmn`), draw.io (`.drawio`), Mermaid, PlantUML |

| Output | What you get |
|---|---|
| Visio `.vsdx` | Editable shapes, connectors glued to their shapes, pools and lanes as groups, and Shape Data on every step (type, lane, systems, inputs, outputs, duration, issues) |
| BPMN 2.0 `.bpmn` | Semantic model and diagram layout for Camunda, Bizagi, Signavio, bpmn.io and other BPMN tools |
| draw.io `.drawio` | Native BPMN shapes inside real swimlane containers; also opens in Lucidchart and Confluence |
| SVG, PNG, PDF | The diagram as an image or a printable page |
| Reports | Word, PDF, HTML or Markdown, with the process map highlighting the steps that have something to improve |

## Reports

You pick what you want to find out. The reports are written for the owner of the company, in everyday words. Each one has a short summary, a score with its breakdown, what was found (what happens, how we know, why it matters and what to do), the tables that belong to the theme, a plan in order and the questions still open.

| What you find out | Known as | What you find out | Known as |
|---|---|---|---|
| Where you can spend less | Cost reduction | Which rules are not being met | Compliance |
| Where the work gets stuck | Bottlenecks | What you can prove later | Auditability |
| What can go wrong | Risks and controls | If someone or something is missing | Continuity |
| Who does what | Roles and responsibilities (RACI) | Where mistakes start | Quality |
| A guide for training someone new | Procedure (SOP) | The systems and spreadsheets in use | Systems and data |
| What can be automated | Automation and AI | How to tell if it is going well | Indicators (KPIs) |
| How the customer sees it | Customer experience | How organised it already is | Maturity |
| Care with personal data | GDPR / LGPD | The big picture | Executive overview |
| What is done for nothing | Lean analysis | How it could work better | Redesign (to-be) |

You can also ask **another question** in your own words. Reports can be written in a language different from the diagram's.

## BPMN quality check

Every model is checked for errors (missing start or end events, dead ends, unreachable steps, misused events), for violations of modelling conventions (gateways that split and merge at once, unlabelled decisions, implicit splits) and for readability. What somebody who knows the work can settle is asked in plain words under **To settle**, next to the questions the material left open. The score, the whole list and the corrections applied automatically are one click away in the same place, for those who know BPMN.

## Privacy

- Analyses, settings and API keys are stored only on your device (browser storage).
- Your files are sent only to the AI provider you configured. With a local model they never leave your computer.
- There is no telemetry and no account.

## Languages

The interface is available in English, Português (Brasil) and Español. Diagrams and reports can be produced in 13 languages, or follow the language of the source material. To add an interface language, copy `src/i18n/locales/en.json`, translate it and register it in `src/i18n/index.ts` and `src/state/settings.ts`.

## Development

```bash
npm run dev
```

```bash
npm test
```

```bash
npm run build && npm run e2e
```

```bash
npm run build && npm run e2e:desktop
```

```bash
npm run desktop
```

| Path | Contents |
|---|---|
| `src/core/model` | The process model, the normaliser that repairs AI output, the BPMN rule checker, the corrections made by hand or in words, the comparison of two versions |
| `src/core/layout` | Swimlane-aware automatic layout and orthogonal routing |
| `src/core/render` | BPMN symbols and the SVG renderer |
| `src/core/export`, `src/core/import` | Readers and writers for every file format |
| `src/core/report` | Report themes, report structure and its writers |
| `src/ai` | Providers (Claude through the official SDK, OpenAI-compatible, Ollama), prompts and the analysis pipeline |
| `src/ui`, `src/state` | The React interface and its state |
| `electron` | The desktop shell |
| `tests`, `e2e`, `e2e-desktop` | Unit tests, browser tests and desktop app tests |

The unit tests cover the model, the layout (no overlapping shapes, no flow through a shape), round trips through every file format and the AI layer against scripted responses. The end-to-end tests drive the built app in a real browser, and the desktop tests open the packaged app on Linux, Windows and macOS. To test with a real AI, follow the [test script](docs/teste-ia-real/roteiro.md) (in Portuguese).

## Deploying

**Web app.** In the repository settings, open *Pages* and choose *GitHub Actions* as the source. The `Deploy the web app to GitHub Pages` workflow then publishes every push to the default branch. To publish straight away, open the *Actions* tab, pick that workflow and choose *Run workflow*.

**Desktop apps.** Publish a release on GitHub with a new tag such as `v0.1.0`. The `Build the desktop apps` workflow builds a Windows installer and portable `.exe`, macOS `.dmg` files and a Linux AppImage and `.deb`, and attaches them to the release a few minutes later. (Pushing the tag from the command line works too: the files then go to a draft release.) The builds are not code-signed, so Windows SmartScreen and macOS Gatekeeper warn on first launch.

## Status

SuperProcess is new. What has and has not been verified:

- The Visio writer is tested by reading its files back and by opening them in LibreOffice Draw. It has not yet been opened in Microsoft Visio itself; if Visio reports a problem, please open an issue with the file.
- The draw.io writer is tested by reading its files back and against draw.io's own BPMN shape definitions. The files have not been opened in draw.io itself.
- The desktop app is opened and driven automatically on Linux, Windows and macOS (Apple silicon). The installers themselves and the native "Save as" and print windows are not covered by those tests. Printing the steps was tried separately: on Linux and Windows up to the printed page, on macOS only opening and cancelling the window.
- The automated tests run AI providers against scripted responses that follow their documented protocols, not against the live services. Maps and reports have also been tried by hand with Gemini Flash-Lite and Gemma 4, connected directly to Google, and with a free model through OpenRouter. Most of the free models there were busy when tried, and the map of the sample meeting took ten minutes.
- The comparison with the meeting is made by the AI too. It finds many omissions, not all of them, so have the people who do the work review the map and correct it in the app.
- PDF reports use a font that covers Latin, Cyrillic and Greek. For other scripts, use Word or HTML.
- Legacy `.vsd` files must be saved as `.vsdx` first. Audio is not transcribed: add the transcript.

## License

[MIT](LICENSE)
