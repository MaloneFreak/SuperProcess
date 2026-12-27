/**
 * The ready-made processes. Each one is a common way of working in a small
 * company; the questions change it into the way this company works.
 */
import type { Template, Text } from './build';

const OWNER: Text = ['Owner', 'Dono', 'Dueño'];
const MANAGER: Text = ['Area manager', 'Gerente da área', 'Gerente del área'];
const FINANCE: Text = ['Finance', 'Financeiro', 'Finanzas'];
const SALES: Text = ['Salesperson', 'Vendedor', 'Vendedor'];

const THE_OWNER: Text = ['The owner', 'O dono', 'El dueño'];
const THE_MANAGER: Text = ['The area manager', 'O gerente da área', 'El gerente del área'];
const FINANCE_DOES: Text = ['Finance', 'O financeiro', 'Finanzas'];
const YES: Text = ['Yes', 'Sim', 'Sí'];
const NO: Text = ['No', 'Não', 'No'];

const purchasing: Template = {
  id: 'purchasing',
  name: ['Purchasing', 'Compras', 'Compras'],
  span: ['From the request to the payment', 'Do pedido ao pagamento', 'De la solicitud al pago'],
  ask: ['How does your company buy things?', 'Como são as compras na sua empresa?', '¿Cómo son las compras en su empresa?'],
  summary: [
    'Somebody asks for something the company needs. The price is checked, the purchase is approved and made, the delivery is checked and the invoice is paid.',
    'Alguém pede algo de que a empresa precisa. O preço é levantado, a compra é aprovada e feita, a entrega é conferida e a nota é paga.',
    'Alguien pide algo que la empresa necesita. Se consulta el precio, se aprueba y se hace la compra, se revisa la entrega y se paga la factura.',
  ],
  questions: [
    {
      id: 'approver',
      text: ['Who approves purchases?', 'Quem aprova as compras?', '¿Quién aprueba las compras?'],
      options: [
        THE_OWNER,
        THE_MANAGER,
        ['The manager, and the owner too for large purchases', 'O gerente, e o dono também nas compras grandes', 'El gerente, y también el dueño en las compras grandes'],
      ],
      preset: 2,
      amount: { option: 2, label: ['The owner approves above', 'O dono aprova acima de', 'El dueño aprueba por encima de'], preset: ['5,000', 'R$ 5.000', '5.000'] },
    },
    {
      id: 'quotes',
      text: ['Do you ask for more than one quote?', 'Vocês pedem mais de um orçamento?', '¿Piden más de un presupuesto?'],
      options: [
        ['Yes, three', 'Sim, três', 'Sí, tres'],
        ['No, just one', 'Não, só um', 'No, solo uno'],
      ],
      preset: 0,
    },
    {
      id: 'receiver',
      text: ['Who checks the delivery?', 'Quem confere a entrega?', '¿Quién revisa la entrega?'],
      options: [
        ['Whoever asked for it', 'Quem pediu', 'Quien lo pidió'],
        ['The warehouse', 'O estoque', 'El almacén'],
      ],
      preset: 0,
    },
    { id: 'payer', text: ['Who pays the invoice?', 'Quem paga a nota?', '¿Quién paga la factura?'], options: [FINANCE_DOES, THE_OWNER], preset: 0 },
  ],
  draw: (map, { choice, amount }) => {
    const requester: Text = ['Requester', 'Quem pediu', 'Solicitante'];
    const buyer: Text = ['Purchasing', 'Compras', 'Compras'];
    const approver = choice('approver') === 0 ? OWNER : MANAGER;
    const large = choice('approver') === 2;
    const three = choice('quotes') === 0;
    const receiver: Text = choice('receiver') === 0 ? requester : ['Warehouse', 'Estoque', 'Almacén'];
    const payer = choice('payer') === 0 ? FINANCE : OWNER;
    const limit = amount('approver');

    map.start('need', requester, ['Something is needed', 'Falta algo na empresa', 'Falta algo en la empresa'], 'request');
    map.step('request', requester, ['Make the purchase request', 'Fazer o pedido de compra', 'Hacer la solicitud de compra'], 'quote');
    if (three) {
      map.step('quote', buyer, ['Ask for three quotes', 'Pedir três orçamentos', 'Pedir tres presupuestos'], 'choose');
      map.step('choose', buyer, ['Choose the supplier', 'Escolher o fornecedor', 'Elegir al proveedor'], 'approve');
    } else map.step('quote', buyer, ['Ask for the quote', 'Pedir o orçamento', 'Pedir el presupuesto'], 'approve');
    map.step('approve', approver, ['Review the purchase', 'Analisar a compra', 'Analizar la compra'], 'approved');
    map.ask('approved', approver, ['Purchase approved?', 'Compra aprovada?', '¿Compra aprobada?'], large ? 'large' : 'buy', 'refuse');
    if (large) {
      map.ask('large', approver, [`Amount above ${limit}?`, `Valor acima de ${limit}?`, `¿Importe superior a ${limit}?`], 'approve2', 'buy');
      map.step('approve2', OWNER, ['Review the large purchase', 'Analisar a compra grande', 'Analizar la compra grande'], 'approved2');
      map.ask('approved2', OWNER, ['Owner approved?', 'Dono aprovou?', '¿Aprobó el dueño?'], 'buy', 'refuse');
    }
    map.step('refuse', buyer, ['Tell the requester it was not approved', 'Avisar que não foi aprovada', 'Avisar que no fue aprobada'], 'refused');
    map.end('refused', buyer, ['Purchase refused', 'Compra recusada', 'Compra rechazada']);
    map.step('buy', buyer, ['Place the order with the supplier', 'Fechar a compra com o fornecedor', 'Cerrar la compra con el proveedor'], 'receive');
    map.step('receive', receiver, ['Receive and check the delivery', 'Receber e conferir a entrega', 'Recibir y revisar la entrega'], 'right');
    map.ask('right', receiver, ['Everything as ordered?', 'Veio tudo certo?', '¿Llegó todo bien?'], 'pay', 'fix');
    map.step('fix', buyer, ['Sort it out with the supplier', 'Resolver com o fornecedor', 'Resolverlo con el proveedor'], 'receive');
    map.step('pay', payer, ['Pay the invoice', 'Pagar a nota', 'Pagar la factura'], 'done');
    map.end('done', payer, ['Purchase completed', 'Compra concluída', 'Compra terminada']);
  },
};

const sales: Template = {
  id: 'sales',
  name: ['Sales', 'Vendas', 'Ventas'],
  span: ['From the first contact to the delivery', 'Do primeiro contato à entrega', 'Del primer contacto a la entrega'],
  ask: ['How does your company sell?', 'Como são as vendas na sua empresa?', '¿Cómo son las ventas en su empresa?'],
  summary: [
    'A customer gets in touch, hears the price and decides. When the sale is closed, the order is recorded, invoiced, delivered and paid.',
    'Um cliente entra em contato, recebe o preço e decide. Fechada a venda, o pedido é registrado, faturado, entregue e pago.',
    'Un cliente se pone en contacto, recibe el precio y decide. Cerrada la venta, el pedido se registra, se factura, se entrega y se cobra.',
  ],
  questions: [
    { id: 'seller', text: ['Who talks to the customer?', 'Quem atende o cliente?', '¿Quién atiende al cliente?'], options: [['A salesperson', 'Um vendedor', 'Un vendedor'], THE_OWNER], preset: 0 },
    {
      id: 'quote',
      text: ['Do you send a written quote?', 'Vocês mandam orçamento por escrito?', '¿Envían presupuesto por escrito?'],
      options: [YES, ['No, we just tell the price', 'Não, só passamos o preço', 'No, solo damos el precio']],
      preset: 0,
    },
    {
      id: 'discount',
      text: ['Does a discount need approval?', 'Desconto precisa de aprovação?', '¿Un descuento necesita aprobación?'],
      options: [['Yes, from the owner', 'Sim, do dono', 'Sí, del dueño'], NO],
      preset: 0,
    },
    {
      id: 'payment',
      text: ['When does the customer pay?', 'Quando o cliente paga?', '¿Cuándo paga el cliente?'],
      options: [
        ['Before the delivery', 'Antes da entrega', 'Antes de la entrega'],
        ['After the delivery', 'Depois da entrega', 'Después de la entrega'],
      ],
      preset: 0,
    },
  ],
  draw: (map, { choice }) => {
    const seller = choice('seller') === 0 ? SALES : OWNER;
    const delivery: Text = ['Delivery', 'Entrega', 'Entrega'];
    const discount = choice('discount') === 0;
    const before = choice('payment') === 0;
    const decided = discount ? 'discount' : 'closed';

    map.start('contact', seller, ['Customer gets in touch', 'Cliente entra em contato', 'El cliente se pone en contacto'], 'need');
    map.step('need', seller, ['Find out what the customer needs', 'Entender o que o cliente precisa', 'Entender qué necesita el cliente'], 'price');
    if (choice('quote') === 0) map.step('price', seller, ['Write and send the quote', 'Montar e enviar o orçamento', 'Preparar y enviar el presupuesto'], decided);
    else map.step('price', seller, ['Tell the price and the delivery date', 'Passar o preço e o prazo', 'Dar el precio y el plazo'], decided);
    if (discount) {
      map.ask('discount', seller, ['Customer asked for a discount?', 'Cliente pediu desconto?', '¿El cliente pidió descuento?'], 'allow', 'closed');
      map.step('allow', OWNER, ['Decide on the discount', 'Decidir o desconto', 'Decidir el descuento'], 'answer');
      map.step('answer', seller, ['Give the customer the final price', 'Passar o preço final ao cliente', 'Dar el precio final al cliente'], 'closed');
    }
    map.ask('closed', seller, ['Did the customer buy?', 'Cliente fechou a compra?', '¿El cliente cerró la compra?'], 'order', 'reason');
    map.step('reason', seller, ['Write down why the sale was lost', 'Anotar por que a venda não saiu', 'Anotar por qué no se vendió'], 'lost');
    map.end('lost', seller, ['Sale lost', 'Venda perdida', 'Venta perdida']);
    map.step('order', seller, ['Record the order', 'Registrar o pedido', 'Registrar el pedido'], before ? 'paid' : 'invoice');
    map.step('paid', FINANCE, ['Receive the payment', 'Receber o pagamento', 'Recibir el pago'], before ? 'invoice' : 'done');
    map.step('invoice', FINANCE, ['Issue the invoice', 'Emitir a nota fiscal', 'Emitir la factura'], 'deliver');
    map.step('deliver', delivery, ['Pick, pack and deliver the order', 'Separar e entregar o pedido', 'Preparar y entregar el pedido'], before ? 'done' : 'paid');
    map.end('done', before ? delivery : FINANCE, ['Sale completed', 'Venda concluída', 'Venta terminada']);
  },
};

const hiring: Template = {
  id: 'hiring',
  name: ['Hiring', 'Contratação', 'Contratación'],
  span: ['From the open position to the first day', 'Da vaga aberta ao primeiro dia', 'De la vacante al primer día'],
  ask: ['How does your company hire people?', 'Como são as contratações na sua empresa?', '¿Cómo contrata su empresa?'],
  summary: [
    'Somebody is missing in the team. The position is described and announced, candidates are chosen and interviewed, and whoever accepts the offer is registered before the first day.',
    'Falta alguém na equipe. A vaga é descrita e divulgada, os candidatos são escolhidos e entrevistados, e quem aceita a proposta é registrado antes do primeiro dia.',
    'Falta alguien en el equipo. La vacante se describe y se publica, se eligen y entrevistan candidatos, y quien acepta la oferta queda registrado antes del primer día.',
  ],
  questions: [
    {
      id: 'recruiter',
      text: ['Who announces the position and talks to candidates?', 'Quem divulga a vaga e fala com os candidatos?', '¿Quién publica la vacante y habla con los candidatos?'],
      options: [['Human resources', 'O RH', 'Recursos humanos'], THE_MANAGER, THE_OWNER],
      preset: 0,
    },
    { id: 'chooser', text: ['Who has the final word?', 'Quem escolhe a pessoa?', '¿Quién elige a la persona?'], options: [THE_MANAGER, THE_OWNER], preset: 0 },
    { id: 'test', text: ['Is there a practical test?', 'Tem teste prático?', '¿Hay prueba práctica?'], options: [YES, NO], preset: 1 },
    {
      id: 'paperwork',
      text: ['Who takes care of the paperwork?', 'Quem cuida da papelada?', '¿Quién se ocupa del papeleo?'],
      options: [
        ['Human resources', 'O RH', 'Recursos humanos'],
        ['The accountant', 'O contador', 'El contador'],
      ],
      preset: 1,
    },
  ],
  draw: (map, { choice }) => {
    const hr: Text = ['Human resources', 'RH', 'Recursos humanos'];
    const recruiter = [hr, MANAGER, OWNER][choice('recruiter')];
    const chooser = choice('chooser') === 0 ? MANAGER : OWNER;
    const clerk: Text = choice('paperwork') === 0 ? hr : ['Accountant', 'Contador', 'Contador'];
    const test = choice('test') === 0;

    map.start('gap', MANAGER, ['Somebody is missing in the team', 'Falta alguém na equipe', 'Falta alguien en el equipo'], 'describe');
    map.step('describe', MANAGER, ['Describe the position and the pay', 'Descrever a vaga e o salário', 'Describir la vacante y el salario'], 'announce');
    map.step('announce', recruiter, ['Announce the position', 'Divulgar a vaga', 'Publicar la vacante'], 'screen');
    map.step('screen', recruiter, ['Pick the best applications', 'Separar os melhores currículos', 'Separar los mejores currículos'], 'interview');
    map.step('interview', chooser, ['Interview the candidates', 'Entrevistar os candidatos', 'Entrevistar a los candidatos'], test ? 'test' : 'found');
    if (test) map.step('test', chooser, ['Give the practical test', 'Aplicar o teste prático', 'Hacer la prueba práctica'], 'found');
    map.ask('found', chooser, ['Found the right person?', 'Encontrou a pessoa certa?', '¿Encontró a la persona adecuada?'], 'offer', 'announce');
    map.step('offer', recruiter, ['Make the offer', 'Fazer a proposta', 'Hacer la oferta'], 'accepted');
    map.ask('accepted', recruiter, ['Offer accepted?', 'Proposta aceita?', '¿Oferta aceptada?'], 'papers', 'screen');
    map.step('papers', clerk, ['Ask for the documents', 'Pedir os documentos', 'Pedir los documentos'], 'checks');
    map.step('checks', clerk, ['Do the checks required before the start', 'Marcar o exame admissional', 'Hacer los trámites previos al ingreso'], 'register');
    map.step('register', clerk, ['Register the person before the first day', 'Registrar a pessoa antes do primeiro dia', 'Registrar a la persona antes del primer día'], 'welcome');
    map.step('welcome', MANAGER, ['Welcome the person on the first day', 'Receber a pessoa no primeiro dia', 'Recibir a la persona el primer día'], 'done');
    map.end('done', MANAGER, ['Person hired', 'Pessoa contratada', 'Persona contratada']);
  },
};

const payables: Template = {
  id: 'payables',
  name: ['Bills to pay', 'Contas a pagar', 'Cuentas por pagar'],
  span: ['From the bill to the receipt', 'Da conta recebida ao comprovante', 'De la cuenta recibida al comprobante'],
  ask: ['How does your company pay its bills?', 'Como as contas são pagas na sua empresa?', '¿Cómo se pagan las cuentas en su empresa?'],
  summary: [
    'A bill arrives, its amount and due date are recorded, it is checked and approved, paid on the right day, and the receipt is filed.',
    'Chega uma conta, o valor e o vencimento são anotados, ela é conferida e aprovada, paga no dia certo, e o comprovante é guardado.',
    'Llega una cuenta, se anotan el importe y el vencimiento, se revisa y se aprueba, se paga el día correcto y se archiva el comprobante.',
  ],
  questions: [
    {
      id: 'match',
      text: ['Is the bill compared with what was bought?', 'A conta é conferida com o que foi comprado?', '¿Se compara la cuenta con lo comprado?'],
      options: [YES, NO],
      preset: 0,
    },
    {
      id: 'approver',
      text: ['Who approves the payment?', 'Quem aprova o pagamento?', '¿Quién aprueba el pago?'],
      options: [THE_OWNER, THE_MANAGER, ['Nobody, it is just paid', 'Ninguém, paga direto', 'Nadie, se paga directamente']],
      preset: 0,
    },
    {
      id: 'day',
      text: ['When are bills paid?', 'Quando as contas são pagas?', '¿Cuándo se pagan las cuentas?'],
      options: [
        ['On the due date', 'No dia do vencimento', 'El día del vencimiento'],
        ['On fixed days of the week', 'Em dias fixos da semana', 'En días fijos de la semana'],
      ],
      preset: 0,
    },
    { id: 'payer', text: ['Who makes the payment?', 'Quem faz o pagamento?', '¿Quién hace el pago?'], options: [FINANCE_DOES, THE_OWNER], preset: 0 },
  ],
  draw: (map, { choice }) => {
    const match = choice('match') === 0;
    const approver = [OWNER, MANAGER, null][choice('approver')];
    const payer = choice('payer') === 0 ? FINANCE : OWNER;
    const ready = approver ? 'approve' : 'day';

    map.start('bill', FINANCE, ['A bill arrives', 'Chega uma conta', 'Llega una cuenta'], 'record');
    map.step('record', FINANCE, ['Write down the amount and the due date', 'Anotar o valor e o vencimento', 'Anotar el importe y el vencimiento'], match ? 'check' : ready);
    if (match) {
      map.step('check', FINANCE, ['Compare it with what was bought', 'Conferir com o que foi comprado', 'Compararla con lo comprado'], 'right');
      map.ask('right', FINANCE, ['Is everything right?', 'Está tudo certo?', '¿Está todo bien?'], ready, 'correct');
      map.step('correct', FINANCE, ['Ask the supplier to correct it', 'Pedir a correção ao fornecedor', 'Pedir la corrección al proveedor'], 'check');
    }
    if (approver) {
      map.step('approve', approver, ['Review the payment', 'Analisar o pagamento', 'Analizar el pago'], 'approved');
      map.ask('approved', approver, ['Payment approved?', 'Pagamento aprovado?', '¿Pago aprobado?'], 'day', 'refuse');
      map.step('refuse', FINANCE, ['Tell whoever made the purchase', 'Avisar quem fez a compra', 'Avisar a quien hizo la compra'], 'refused');
      map.end('refused', FINANCE, ['Bill not approved', 'Conta não aprovada', 'Cuenta no aprobada']);
    }
    map.wait('day', payer, choice('day') === 0 ? ['Due date', 'Dia do vencimento', 'Día del vencimiento'] : ['Next payment day', 'Próximo dia de pagamento', 'Próximo día de pago'], 'pay');
    map.step('pay', payer, ['Pay the bill', 'Pagar a conta', 'Pagar la cuenta'], 'file');
    map.step('file', FINANCE, ['File the receipt and mark the bill as paid', 'Guardar o comprovante e dar baixa', 'Archivar el comprobante y marcar como pagada'], 'done');
    map.end('done', FINANCE, ['Bill paid', 'Conta paga', 'Cuenta pagada']);
  },
};

const collections: Template = {
  id: 'collections',
  name: ['Late payments', 'Cobrança', 'Cobranza'],
  span: ['From the due date to an agreement', 'Do vencimento ao acordo com o cliente', 'Del vencimiento al acuerdo con el cliente'],
  ask: ['How does your company collect late payments?', 'Como é a cobrança na sua empresa?', '¿Cómo es la cobranza en su empresa?'],
  summary: [
    'When a customer does not pay on time, somebody gets in touch and agrees on a new date. Without an agreement, the company decides what to do about the debt.',
    'Quando um cliente não paga no prazo, alguém entra em contato e combina uma nova data. Sem acordo, a empresa decide o que fazer com a dívida.',
    'Cuando un cliente no paga a tiempo, alguien se pone en contacto y acuerda una nueva fecha. Sin acuerdo, la empresa decide qué hacer con la deuda.',
  ],
  questions: [
    { id: 'reminder', text: ['Do you send a reminder before the due date?', 'Vocês mandam lembrete antes do vencimento?', '¿Envían un recordatorio antes del vencimiento?'], options: [YES, NO], preset: 0 },
    { id: 'caller', text: ['Who talks to the customer?', 'Quem fala com o cliente?', '¿Quién habla con el cliente?'], options: [FINANCE_DOES, ['The salesperson', 'O vendedor', 'El vendedor']], preset: 0 },
    { id: 'instalments', text: ['Can the customer pay in instalments?', 'O cliente pode parcelar a dívida?', '¿El cliente puede pagar en cuotas?'], options: [YES, NO], preset: 0 },
    { id: 'decider', text: ['Who decides when there is no agreement?', 'Quem decide quando não há acordo?', '¿Quién decide cuando no hay acuerdo?'], options: [THE_OWNER, FINANCE_DOES], preset: 0 },
  ],
  draw: (map, { choice }) => {
    const caller = choice('caller') === 0 ? FINANCE : SALES;
    const decider = choice('decider') === 0 ? OWNER : FINANCE;

    if (choice('reminder') === 0) {
      map.start('due', FINANCE, ['The due date is near', 'O vencimento está chegando', 'Se acerca el vencimiento'], 'remind');
      map.step('remind', FINANCE, ['Send the customer a reminder', 'Mandar um lembrete ao cliente', 'Enviar un recordatorio al cliente'], 'after');
      map.wait('after', FINANCE, ['Day after the due date', 'Dia seguinte ao vencimento', 'Día siguiente al vencimiento'], 'check');
    } else map.start('due', FINANCE, ['The due date has passed', 'O vencimento passou', 'Pasó el vencimiento'], 'check');
    map.step('check', FINANCE, ['Check whether the money came in', 'Conferir se o dinheiro entrou', 'Comprobar si entró el dinero'], 'paid');
    map.ask('paid', FINANCE, ['Did the customer pay?', 'Cliente pagou?', '¿Pagó el cliente?'], 'close', 'call');
    map.step('close', FINANCE, ['Mark the payment as received', 'Dar baixa no pagamento', 'Registrar el pago'], 'done');
    map.end('done', FINANCE, ['Payment received', 'Pagamento recebido', 'Pago recibido']);
    map.step('call', caller, ['Talk to the customer', 'Falar com o cliente', 'Hablar con el cliente'], 'agreed');
    map.ask('agreed', caller, ['Agreed on a new date?', 'Combinou uma nova data?', '¿Acordó una nueva fecha?'], 'record', 'decide');
    if (choice('instalments') === 0) map.step('record', caller, ['Write down the instalments agreed', 'Anotar as parcelas combinadas', 'Anotar las cuotas acordadas'], 'date');
    else map.step('record', caller, ['Write down the date agreed', 'Anotar a data combinada', 'Anotar la fecha acordada'], 'date');
    map.wait('date', FINANCE, ['The date agreed', 'Data combinada', 'Fecha acordada'], 'check');
    map.step('decide', decider, ['Decide what to do about the debt', 'Decidir o que fazer com a dívida', 'Decidir qué hacer con la deuda'], 'open');
    map.end('open', decider, ['No agreement', 'Sem acordo', 'Sin acuerdo']);
  },
};

const complaints: Template = {
  id: 'complaints',
  name: ['Complaints', 'Atendimento', 'Reclamos'],
  span: ['From the complaint to the answer', 'Da reclamação à resposta', 'Del reclamo a la respuesta'],
  ask: ['How does your company deal with complaints?', 'Como as reclamações são tratadas na sua empresa?', '¿Cómo se atienden los reclamos en su empresa?'],
  summary: [
    'A customer complains. The complaint is recorded, its cause is found, the money is returned or the product exchanged when that is the case, and the customer gets an answer.',
    'Um cliente reclama. A reclamação é anotada, a causa é descoberta, o dinheiro é devolvido ou o produto trocado quando é o caso, e o cliente recebe uma resposta.',
    'Un cliente reclama. El reclamo se anota, se busca la causa, se devuelve el dinero o se cambia el producto cuando corresponde, y el cliente recibe una respuesta.',
  ],
  questions: [
    { id: 'agent', text: ['Who hears the customer?', 'Quem atende o cliente?', '¿Quién atiende al cliente?'], options: [['Customer service', 'O atendimento', 'Atención al cliente'], THE_OWNER], preset: 0 },
    {
      id: 'solver',
      text: ['Who finds the solution?', 'Quem encontra a solução?', '¿Quién encuentra la solución?'],
      options: [
        ['The same person', 'A mesma pessoa', 'La misma persona'],
        ['The area where it went wrong', 'A área onde deu errado', 'El área donde falló'],
      ],
      preset: 1,
    },
    {
      id: 'refund',
      text: ['Does a refund or an exchange need approval?', 'Devolução ou troca precisa de aprovação?', '¿Una devolución o un cambio necesita aprobación?'],
      options: [['Yes, from the owner', 'Sim, do dono', 'Sí, del dueño'], NO],
      preset: 0,
    },
    { id: 'follow', text: ['Do you ask whether the customer is satisfied?', 'Vocês perguntam se o cliente ficou satisfeito?', '¿Preguntan si el cliente quedó satisfecho?'], options: [YES, NO], preset: 0 },
  ],
  draw: (map, { choice }) => {
    const agent: Text = choice('agent') === 0 ? ['Customer service', 'Atendimento', 'Atención al cliente'] : OWNER;
    const solver: Text = choice('solver') === 0 ? agent : ['Area responsible', 'Área responsável', 'Área responsable'];
    const approval = choice('refund') === 0;
    const follow = choice('follow') === 0;

    map.start('complaint', agent, ['Customer complains', 'Cliente reclama', 'El cliente reclama'], 'record');
    map.step('record', agent, ['Write down the complaint', 'Anotar a reclamação', 'Anotar el reclamo'], 'promise');
    map.step('promise', agent, ['Tell the customer when to expect an answer', 'Dizer ao cliente o prazo da resposta', 'Decir al cliente el plazo de respuesta'], 'solve');
    map.step('solve', solver, ['Find the cause and the solution', 'Descobrir a causa e a solução', 'Encontrar la causa y la solución'], 'money');
    map.ask('money', solver, ['Refund or exchange?', 'É caso de devolução ou troca?', '¿Corresponde devolución o cambio?'], approval ? 'approve' : 'refund', 'reply');
    if (approval) {
      map.step('approve', OWNER, ['Review the refund or exchange', 'Analisar a devolução ou troca', 'Analizar la devolución o el cambio'], 'approved');
      map.ask('approved', OWNER, ['Approved?', 'Aprovada?', '¿Aprobada?'], 'refund', 'reply');
    }
    map.step('refund', FINANCE, ['Make the refund or exchange', 'Fazer a devolução ou troca', 'Hacer la devolución o el cambio'], 'reply');
    map.step('reply', agent, ['Answer the customer', 'Responder ao cliente', 'Responder al cliente'], follow ? 'happy' : 'learn');
    if (follow) map.ask('happy', agent, ['Is the customer satisfied?', 'Cliente ficou satisfeito?', '¿El cliente quedó satisfecho?'], 'learn', 'solve');
    map.step('learn', agent, ['Write down the cause so it does not happen again', 'Anotar a causa para não repetir', 'Anotar la causa para que no se repita'], 'done');
    map.end('done', agent, ['Complaint settled', 'Reclamação resolvida', 'Reclamo resuelto']);
  },
};

export const TEMPLATES: readonly Template[] = [purchasing, sales, hiring, payables, collections, complaints];
