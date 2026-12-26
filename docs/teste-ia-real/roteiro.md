# Roteiro de teste com uma IA de verdade

Os testes automáticos usam respostas de IA simuladas. Este roteiro cobre o que eles não veem: a qualidade do mapa, o tempo de espera e o comportamento de uma IA local com uma reunião longa. A parte 1 é gratuita e roda no seu computador. A parte 2 é opcional e usa uma chave sua.

**Reserve** cerca de 20 minutos de atenção. A espera da IA local vem por cima disso e depende do computador.

## Antes de começar

1. Use uma versão do app mais nova que a `v0.1.0`, que ainda falha com reuniões longas. Se não houver release mais nova, abra [Build the desktop apps](https://github.com/MaloneFreak/SuperProcess/actions/workflows/release.yml), clique em **Run workflow** e baixe o arquivo do seu sistema no fim da página da execução. O sistema avisa que o app não é assinado; isso é esperado.
2. Instale o [Ollama](https://ollama.com/download) e deixe-o aberto.
3. Baixe [`reuniao-longa.txt`](reuniao-longa.txt). É uma reunião fictícia de 28 minutos sobre devolução de mercadorias, com conversa paralela e correções no final, como numa reunião real.

## Parte 1: IA local

### 1. Conectar

Na tela inicial, escolha **IA local** e **Ollama**. Baixe um modelo que caiba na sua memória: `qwen3:4b` com 8 GB, `qwen3:8b` com 16 GB. Clique em **Testar conexão**.

- [ ] O app encontrou o Ollama sozinho.
- [ ] O download mostrou o progresso e o modelo ficou "Em uso".

### 2. Reunião curta

Na tela inicial, clique em **Usar uma transcrição de exemplo** e depois em **Analisar**.

- [ ] A análise terminou. Tempo: ______
- [ ] O diagrama tem início, fim e decisões com nome.
- [ ] **Salvar diagrama** abriu a janela do sistema, e o arquivo abre no Visio ou no draw.io.

### 3. Reunião longa

Adicione `reuniao-longa.txt` e analise duas vezes, mudando só a **Janela de contexto** nas Configurações:

| Rodada | Janela | O que deve acontecer |
|---|---|---|
| A | 8.192 | Aparece "Condensando transcrições longas", com cerca de 5 partes, e depois o mapa |
| B | 16.384 (padrão) | Vai direto para "Entendendo o processo", sem condensar. Usa mais memória |

- [ ] A terminou. Tempo: ______ Etapas: ______
- [ ] B terminou. Tempo: ______ Etapas: ______

Depois do mapa, o app mostra "Conferindo o mapa com o material" (em partes quando a reunião não cabe de uma vez) e, se achar diferenças, "Refinando o modelo". Cada uma dessas etapas é mais um pedido à IA e soma tempo.

Se a rodada B travar o computador, cancele e anote. Em qualquer rodada, anote também se a contagem ficou parada por vários minutos sem sinal de vida.

Confira em cada mapa os pontos abaixo. Eles estão espalhados pela reunião, e os três últimos só aparecem no fim:

| O mapa deve mostrar | A | B |
|---|---|---|
| Fora dos 30 dias recusa, exceto defeito de fabricação (garantia de 12 meses) | | |
| Pacote sem código vai para uma área sem responsável (o "limbo") | | |
| Quatro resultados da inspeção: estoque, assistência, descarte, devolver ao cliente | | |
| Produto consertado é testado de novo ao voltar da Tecnofix | | |
| Nota fiscal de entrada antes do reembolso | | |
| Aprovação do gerente acima de **R$ 800**, e não de R$ 500, que foi corrigido na reunião | | |
| Acima de R$ 2.000, duas pessoas inspecionam | | |
| Produto químico é inspecionado pela técnica de segurança | | |

Também não devem aparecer a obra do estacionamento, o bolo nem o dentista.

### 4. Uma reunião sua, de uma hora ou mais

Use a janela padrão, de 16.384. O app deve condensar a reunião, às vezes em mais de uma passada, e entregar o mapa. Se o resultado perder muitos detalhes, repita com 32.768, se a memória permitir.

- [ ] Terminou, ou a mensagem de erro disse o que fazer. Mensagem: ______

### 5. Relatório e cancelamento

- [ ] Gere **um** relatório. Os números citados existem na reunião.
- [ ] Comece outra análise e clique em **Cancelar**. O app volta ao início e o computador para de trabalhar em poucos segundos.
- [ ] Feche e abra o app. As análises continuam no histórico.

Não feche o app durante uma análise ou um relatório: o trabalho em andamento se perde.

## Parte 2: IA na nuvem (opcional)

Use a sua própria chave, digitada só no app, e um material sem dados sigilosos. O Gemini tem um nível gratuito, com poucos pedidos por minuto; o app espera e tenta de novo quando esse limite é atingido. Os outros provedores cobram pelo uso: defina antes um limite de gasto no site deles.

- [ ] Repita a reunião longa. Ela deve ir sem condensar. Tempo: ______ Acertos na tabela: ______ de 8
- [ ] Gere três relatórios de uma vez. Os três terminaram.
- [ ] Troque um caractere da chave e analise. O app diz que a chave foi recusada.

## O que enviar de volta

Para cada falha: a etapa do roteiro, o texto exato do erro, o modelo, a janela de contexto, a memória do computador e uma captura de tela. **Nunca envie a chave de API.** Um mapa que terminou mas errou os pontos da tabela também é uma falha que vale relatar.
