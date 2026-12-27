<p align="center">
  <img src="public/favicon.svg" width="72" alt="">
</p>
<h1 align="center">SuperProcess</h1>
<p align="center">
  Transforme transcrições de reuniões e diagramas existentes em mapas de processo BPMN 2.0 bem formatados<br>
  e em relatórios escritos por IA sobre custos, compliance, auditabilidade, riscos e mais.
</p>
<p align="center">
  <a href="README.md">English</a>
</p>

![Resultado: diagrama BPMN e o mesmo processo contado passo a passo](docs/screenshots/result.png)

## O que ele faz

**Comece por um modelo pronto.** Compras, vendas, contratação, contas a pagar, cobrança e atendimento já vêm no app. Cada um faz quatro perguntas, já respondidas com o mais comum, e o passo a passo muda conforme você responde. Não precisa de IA.

**Ou mostre como é hoje:**

1. **Você adiciona o material.** A transcrição da reunião em que as pessoas explicaram como o trabalho é feito (`.vtt`, `.srt`, `.txt`, `.docx`, `.pdf`, `.json` de ferramentas de transcrição), um diagrama existente (`.vsdx`, `.bpmn`, `.drawio`) ou os dois.
2. **Uma IA mapeia o processo.** Ela lê tudo, reconstrói o processo como ele funciona hoje e o escreve como um modelo BPMN 2.0: raias, tarefas, gateways, eventos, participantes externos e fluxos de mensagem, com os sistemas, documentos, prazos e problemas citados em cada etapa.
3. **O SuperProcess confere e desenha.** O modelo é verificado contra 25 regras BPMN, corrigido quando necessário e diagramado automaticamente, com raias e fluxos ortogonais.
4. **Você lê o passo a passo.** Ao lado do mapa, o processo é contado em frases numeradas: quem faz o quê, o que acontece quando a resposta é não e onde termina. Clique em um passo para achá-lo no mapa, ou imprima o passo a passo para a equipe.
5. **Você acerta o que falta e corrige o que ficou errado.** Uma lista diz em palavras simples o que o mapa ainda não responde, como uma etapa em que o trabalho fica parado ou uma pergunta que a reunião deixou em aberto. Clique em uma etapa para mudar o que é feito, quem faz e para onde vai, para acrescentar uma etapa ou pergunta que faltou, ou para excluir. O mapa se redesenha sozinho e toda correção pode ser desfeita. Não precisa de IA nem de conhecer BPMN. Ou escreva o que está errado com as suas palavras, ou responda a uma pergunta que a reunião deixou em aberto: a IA prepara a correção, você compara o mapa antes e depois, e ele só muda se você aceitar.
6. **Você salva** em Visio, BPMN 2.0, draw.io, SVG, PNG ou PDF.
7. **Você diz o que quer descobrir.** Onde dá para gastar menos, onde o trabalho fica parado, o que pode dar errado, quem faz o quê, um manual para treinar alguém novo e mais 13 temas, ou a sua própria pergunta. A IA escreve um relatório para cada um, em linguagem do dia a dia, salvo em Word, PDF, HTML ou Markdown.

| | |
|---|---|
| ![Tela inicial](docs/screenshots/home.png) | ![Relatórios sendo escritos em paralelo](docs/screenshots/reports-progress.png) |
| ![Um relatório](docs/screenshots/report.png) | ![Modo escuro com a lista do que falta acertar](docs/screenshots/result-dark.png) |

## Como usar

**No navegador.** Sem instalar nada. Depois de ativar o GitHub Pages neste repositório (veja [Publicação](#publicação)), o app fica em `https://malonefreak.github.io/SuperProcess/`. Ele pode ser instalado pela barra de endereços do navegador como um aplicativo que também funciona offline.

**Como programa de desktop.** Baixe o instalador ou a versão portátil para Windows, macOS ou Linux na página de [Releases](../../releases), quando houver uma versão publicada. O app de desktop se conecta a servidores locais de IA sem configuração extra.

**A partir do código-fonte.**

```bash
git clone https://github.com/MaloneFreak/SuperProcess.git
```

```bash
cd SuperProcess && npm install
```

```bash
npm run dev
```

Na primeira execução, o SuperProcess pergunta o idioma e guia você até uma IA gratuita: explica o que o Google faz com o material, abre a página onde se pega a chave, confere a chave colada e escolhe o modelo. Reuniões confidenciais têm um caminho próprio, para o Gemini pago ou uma IA no seu computador. Também dá para escolher outra IA, ou pular essa parte e começar por um modelo pronto ou pelo processo de exemplo que já vem no app.

## Escolhendo a IA

O SuperProcess não tem servidor próprio. Os seus arquivos vão do seu dispositivo direto para a IA que você escolher.

### Nuvem

| Provedor | Observações |
|---|---|
| **Anthropic Claude** (recomendado) | `claude-opus-5-5` por padrão; Fable 5.2, Sonnet 5.5 e Haiku 5.5 também podem ser escolhidos. Usa saída estruturada, raciocínio adaptativo e cache de prompt: ao gerar vários relatórios, as fontes são enviadas uma vez e lidas do cache pelos demais. |
| **Google Gemini** (nível gratuito) | Flash-Lite por padrão, incluído no nível gratuito com um limite por dia. **No nível gratuito, o Google usa o que você envia para melhorar os produtos dele, e revisores humanos podem ler**, então não envie informação confidencial ou pessoal; com a cobrança ativa no projeto da chave, o conteúdo não é usado assim. No Espaço Econômico Europeu, na Suíça e no Reino Unido, os [termos](https://ai.google.dev/gemini-api/terms) do Google só permitem o nível pago. |
| OpenAI, OpenRouter | A lista de modelos é lida da sua conta. |
| Qualquer endpoint compatível com a OpenAI | Informe o endereço e, se preciso, uma chave. |

É necessária uma chave de API do provedor. Fora dos níveis gratuitos, o uso é cobrado por ele.

### Local (privado e gratuito)

Instale o [Ollama](https://ollama.com/download) e o SuperProcess o detecta, lista os modelos que você tem e baixa novos para você, com barra de progresso. O LM Studio funciona pelo servidor local dele.

Um ponto de partida conforme a memória disponível (qualquer modelo da sua biblioteca do Ollama pode ser usado):

| Memória | Modelos |
|---|---|
| 8 GB | `qwen3:4b`, `gemma3:4b` |
| 16 GB | `qwen3:8b`, `gemma3:12b`, `qwen3:14b` |
| 24–32 GB | `gpt-oss:20b`, `gemma3:27b`, `qwen3:32b` |

Modelos maiores mapeiam processos com mais precisão e escrevem relatórios melhores. Transcrições longas que não cabem na janela de contexto de um modelo local são condensadas antes em notas do processo, parte por parte; nada é cortado em silêncio.

> Usando o app web com o Ollama? O Ollama só responde a sites em que confia. Defina a variável de ambiente `OLLAMA_ORIGINS` com o endereço do site (por exemplo `https://malonefreak.github.io`) e reinicie o Ollama. O app de desktop não precisa disso.

## Arquivos

| Entrada | Formatos |
|---|---|
| Transcrições | WebVTT (Teams, Zoom, Meet), SubRip, texto puro, Markdown, JSON do Whisper, WhisperX, AssemblyAI, Deepgram e AWS Transcribe |
| Documentos | Word (`.docx`), PDF (com camada de texto), HTML |
| Diagramas | Visio (`.vsdx`, `.vsdm`), BPMN 2.0 (`.bpmn`), draw.io (`.drawio`), Mermaid, PlantUML |

| Saída | O que você recebe |
|---|---|
| Visio `.vsdx` | Formas editáveis, conectores colados às formas, piscina e raias como grupos e Dados da Forma em cada etapa (tipo, raia, sistemas, entradas, saídas, duração, problemas) |
| BPMN 2.0 `.bpmn` | Modelo semântico e layout do diagrama para Camunda, Bizagi, Signavio, bpmn.io e outras ferramentas BPMN |
| draw.io `.drawio` | Formas BPMN nativas dentro de raias de verdade; também abre no Lucidchart e no Confluence |
| SVG, PNG, PDF | O diagrama como imagem ou página para imprimir |
| Relatórios | Word, PDF, HTML ou Markdown, com o mapa do processo destacando as etapas que têm algo a melhorar |

## Relatórios

Você escolhe o que quer descobrir. Os relatórios são escritos para o dono da empresa, em linguagem do dia a dia. Cada um traz um resumo curto, uma nota com o seu detalhamento, o que foi encontrado (o que acontece, como sabemos, por que isso importa e o que fazer), as tabelas próprias do tema, um plano em ordem e as perguntas em aberto.

| O que você descobre | Também chamado de | O que você descobre | Também chamado de |
|---|---|---|---|
| Onde dá para gastar menos | Redução de custos | As regras que faltam cumprir | Compliance |
| Onde o trabalho fica parado | Gargalos | O que dá para comprovar depois | Auditoria |
| O que pode dar errado | Riscos e controles | E se alguém ou algo faltar | Continuidade |
| Quem faz o quê | Papéis e responsabilidades (RACI) | Onde nascem os erros | Qualidade |
| Manual para treinar alguém novo | Procedimento (POP) | Os sistemas e planilhas usados | Sistemas e dados |
| O que dá para automatizar | Automação e IA | Como saber se está indo bem | Indicadores (KPIs) |
| Como o cliente vê | Experiência do cliente | O quanto já está organizado | Maturidade |
| Cuidado com dados pessoais | LGPD / GDPR | Um retrato geral | Visão executiva |
| O que é feito à toa | Análise Lean | Como poderia funcionar melhor | Redesenho (to-be) |

Também dá para fazer **outra pergunta** com as suas palavras. Os relatórios podem ser escritos em um idioma diferente do diagrama.

## Checagem de qualidade BPMN

Todo modelo é verificado quanto a erros (falta de evento de início ou fim, becos sem saída, etapas inalcançáveis, eventos mal usados), a violações de boas práticas de modelagem (gateways que unem e dividem ao mesmo tempo, decisões sem rótulo, divisões implícitas) e à legibilidade. O que alguém que conhece o trabalho pode resolver é perguntado em palavras simples em **Falta acertar**, junto com as perguntas que o material deixou em aberto. A nota, a lista completa e as correções automáticas ficam a um clique, no mesmo lugar, para quem conhece BPMN.

## Privacidade

- Análises, configurações e chaves de API ficam guardadas apenas no seu dispositivo (armazenamento do navegador).
- Os seus arquivos são enviados somente para o provedor de IA que você configurou. Com um modelo local, eles nunca saem do seu computador.
- Não há telemetria nem conta.

## Idiomas

A interface está disponível em English, Português (Brasil) e Español. Diagramas e relatórios podem ser produzidos em 13 idiomas ou seguir o idioma do material de origem. Para adicionar um idioma de interface, copie `src/i18n/locales/en.json`, traduza e registre em `src/i18n/index.ts` e `src/state/settings.ts`.

## Desenvolvimento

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

| Caminho | Conteúdo |
|---|---|
| `src/core/model` | O modelo do processo, o normalizador que conserta a saída da IA, o verificador de regras BPMN, as correções feitas à mão ou por escrito, a comparação de duas versões |
| `src/core/layout` | Layout automático com raias e roteamento ortogonal |
| `src/core/render` | Símbolos BPMN e o renderizador SVG |
| `src/core/export`, `src/core/import` | Leitores e gravadores de todos os formatos de arquivo |
| `src/core/report` | Temas de relatório, estrutura do relatório e os seus gravadores |
| `src/ai` | Provedores (Claude pelo SDK oficial, compatíveis com OpenAI, Ollama), prompts e o pipeline de análise |
| `src/ui`, `src/state` | A interface em React e o seu estado |
| `electron` | O programa de desktop |
| `tests`, `e2e`, `e2e-desktop` | Testes unitários, testes no navegador e testes do app de desktop |

Os testes unitários cobrem o modelo, o layout (nenhuma forma sobreposta, nenhum fluxo atravessando uma forma), a ida e volta por todos os formatos de arquivo e a camada de IA contra respostas simuladas. Os testes de ponta a ponta dirigem o app compilado em um navegador real, e os do desktop abrem o app empacotado no Linux, no Windows e no macOS. Para testar com uma IA de verdade, siga o [roteiro](docs/teste-ia-real/roteiro.md).

## Publicação

**App web.** Nas configurações do repositório, abra *Pages* e escolha *GitHub Actions* como origem. O workflow `Deploy the web app to GitHub Pages` passa a publicar cada push na branch padrão. Para publicar na hora, abra a aba *Actions*, escolha esse workflow e clique em *Run workflow*.

**Apps de desktop.** Publique uma release no GitHub com uma tag nova, como `v0.1.0`. O workflow `Build the desktop apps` gera o instalador e o `.exe` portátil para Windows, arquivos `.dmg` para macOS e AppImage e `.deb` para Linux, e os anexa à release alguns minutos depois. (Enviar a tag pela linha de comando também funciona: os arquivos vão para um rascunho de release.) Os builds não são assinados digitalmente, então o SmartScreen do Windows e o Gatekeeper do macOS avisam na primeira abertura.

## Situação atual

O SuperProcess é novo. O que foi e o que não foi verificado:

- O gravador de Visio é testado lendo de volta os arquivos gerados e abrindo-os no LibreOffice Draw. Ele ainda não foi aberto no Microsoft Visio em si; se o Visio apontar algum problema, abra uma issue com o arquivo.
- O gravador de draw.io é testado lendo de volta os arquivos e contra as definições de formas BPMN do próprio draw.io. Os arquivos ainda não foram abertos no draw.io em si.
- O app de desktop é aberto e percorrido automaticamente no Linux, no Windows e no macOS (Apple silicon). Esses testes não cobrem os instaladores nem as janelas nativas "Salvar como" e de impressão. A impressão do passo a passo foi experimentada à parte: no Linux e no Windows até a página impressa, no macOS só abrir e cancelar a janela.
- Os provedores de IA são testados contra respostas simuladas que seguem os protocolos documentados, não contra os serviços reais. Mapas e relatórios também foram experimentados à mão com o Gemini Flash-Lite e o Gemma 4, ligados diretamente ao Google, e com um modelo gratuito pelo OpenRouter. A maioria dos modelos gratuitos de lá estava lotada no dia do teste, e o mapa da reunião de exemplo levou dez minutos.
- A comparação com a reunião também é feita pela IA. Ela encontra muitas omissões, mas não todas, então peça a quem faz o trabalho que revise o mapa e o corrija no app.
- Os relatórios em PDF usam uma fonte que cobre latim, cirílico e grego. Para outros alfabetos, use Word ou HTML.
- Arquivos `.vsd` antigos precisam ser salvos como `.vsdx` antes. Áudio não é transcrito: adicione a transcrição.

## Licença

[MIT](LICENSE)
