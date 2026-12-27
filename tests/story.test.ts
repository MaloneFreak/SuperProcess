import { beforeAll, describe, expect, it } from 'vitest';
import { removeNode } from '../src/core/model/edit';
import { normalizeModel } from '../src/core/model/normalize';
import { tellStory } from '../src/core/model/story';
import { storyText } from '../src/core/model/storyText';
import type { ProcessModel } from '../src/core/model/types';
import { initI18n, translatorFor } from '../src/i18n';
import { sampleModel } from '../src/samples/sample';
import { checkStory } from './checkStory';
import { allSymbolsRaw, linearRaw, purchaseRaw, tangledRaw } from './fixtures/models';

beforeAll(() => {
  initI18n('en');
});

const told = (model: ProcessModel): string[] => {
  const { start, steps } = storyText(tellStory(model), model.language, translatorFor(model.language));
  return [start, ...steps.map((step) => [`${step.number}. ${step.who}: ${step.what}`, ...step.notes].join(' | '))];
};

describe('the process in steps', () => {
  const models: Record<string, ProcessModel> = {
    sample: sampleModel('pt-BR'),
    purchase: normalizeModel(purchaseRaw).model,
    linear: normalizeModel(linearRaw).model,
    tangled: normalizeModel(tangledRaw).model,
    allSymbols: normalizeModel(allSymbolsRaw).model,
  };

  for (const [name, model] of Object.entries(models)) {
    it(`tells every step of the ${name} map, also with a step or its paths missing`, () => {
      checkStory(model);
      for (const node of model.nodes) {
        checkStory(removeNode(model, node.id, model.flows.find((flow) => flow.from === node.id)?.id));
        checkStory({ ...model, flows: model.flows.filter((flow) => flow.from !== node.id) });
        checkStory({ ...model, flows: model.flows.filter((flow) => flow.to !== node.id) });
      }
    });
  }

  it('says who does what, and what each answer leads to', () => {
    expect(told(models.sample)).toEqual([
      'Começa quando: Nota fiscal recebida.',
      '1. Contas a pagar: lançar nota no ERP | Nota tem número do pedido? Se sim: ir para o passo 4.',
      '2. Contas a pagar: pedir número do pedido ao solicitante',
      '3. Solicitante: informar número do pedido',
      '4. Contas a pagar: conferir nota, pedido e recebimento | Documentos conferem? Se não: devolver nota ao fornecedor (Contas a pagar); depois, o processo termina (Nota devolvida).',
      '5. Gestor do centro de custo: aprovar nota | Valor acima de 10.000? Se não: ir para o passo 7.',
      '6. Diretor financeiro: aprovar nota',
      '7. Contas a pagar: programar pagamento',
      '8. Tesouraria: esperar (Terça ou quinta)',
      '9. Tesouraria: gerar arquivo de pagamento',
      '10. Tesouraria: enviar arquivo ao portal do banco',
      '11. Tesouraria: autorizar pagamento no portal',
      '12. Tesouraria: esperar (Dia seguinte)',
      '13. Tesouraria: conciliar extrato bancário',
      '14. Tesouraria: marcar nota como paga',
      '15. Tesouraria: enviar comprovante de pagamento | Fim: Nota paga.',
    ]);
  });

  it('tells what runs side by side, what can happen meanwhile and where the process goes back', () => {
    const lines = told(models.purchase);
    expect(lines).toContain(
      '2. Line manager: review request | Request approved? If “Needs changes”: adjust request (Requester); then go back to step 2. If “Rejected”: the process ends (Request rejected). | Amount above 5,000? If no: go to step 5.',
    );
    expect(lines).toContain('4. Procurement: receive quotations | If “5 days” happens: chase suppliers by phone (Procurement); then go back to step 4.');
    expect(lines).toContain('5. Procurement: select supplier | From here on, at the same time: steps 6 and 7.');
    expect(lines).toContain('8. Procurement: send purchase order | Starts only when everything that runs at the same time is done. | End: Order placed.');
  });

  it('says where a map is not finished', () => {
    const open = { ...models.linear, flows: models.linear.flows.slice(0, 2) };
    expect(told(open).join('\n')).toContain('What comes next is missing.');
  });
});
