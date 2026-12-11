import assert from 'node:assert/strict';
import test from 'node:test';
import {
  decodeStatementText,
  parseCsv,
  parseImportAmount,
  parseOfx,
  parseStatement,
  planImport,
  summarizeImport,
} from '../src/importacao.ts';

// Fixtures 100% sintéticas — nenhum dado real de banco.

const OFX_SGML = `OFXHEADER:100
DATA:OFXSGML
VERSION:102
<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS>
<BANKACCTFROM><BANKID>001<ACCTID>12345-6<ACCTTYPE>CHECKING</BANKACCTFROM>
<BANKTRANLIST>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261210120000[-3:BRT]<TRNAMT>-180.00<FITID>fit-1<NAME>CEMIG DISTRIBUICAO<MEMO>Conta de luz</STMTTRN>
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20261205<TRNAMT>4200.00<FITID>fit-2<NAME>SALARIO EMPRESA X</STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261301<TRNAMT>-10.00<FITID>fit-3<NAME>DATA QUEBRADA</STMTTRN>
</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;

const OFX_XML = `<?xml version="1.0" encoding="UTF-8"?>
<OFX><CREDITCARDMSGSRSV1><CCSTMTTRNRS><CCSTMTRS>
<CCACCTFROM><ACCTID>9999</ACCTID></CCACCTFROM>
<BANKTRANLIST>
<STMTTRN><TRNTYPE>DEBIT</TRNTYPE><DTPOSTED>20261211103000</DTPOSTED><TRNAMT>-45.90</TRNAMT><FITID>cc-1</FITID><MEMO>Padaria &amp; Cia</MEMO></STMTTRN>
</BANKTRANLIST></CCSTMTRS></CCSTMTTRNRS></CREDITCARDMSGSRSV1></OFX>`;

test('OFX SGML: conta, sinal, centavos, FITID e erro sem abortar', () => {
  const result = parseOfx(OFX_SGML);
  assert.equal(result.source, 'ofx');
  assert.equal(result.accountInfo.bankId, '001');
  assert.equal(result.accountInfo.accountId, '12345-6');
  assert.equal(result.rows.length, 2);
  assert.deepEqual(
    result.rows.map(row => [row.occurred_on, row.kind, row.amount_cents, row.fitid]),
    [['2026-12-10', 'expense', 18000, 'fit-1'], ['2026-12-05', 'income', 420000, 'fit-2']],
  );
  assert.equal(result.rows[0].description, 'CEMIG DISTRIBUICAO');
  assert.equal(result.rows[0].memo, 'Conta de luz');
  assert.equal(result.errors.length, 1);
});

test('OFX XML (cartão): MEMO vira descrição e entidade é decodificada', () => {
  const result = parseOfx(OFX_XML);
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].description, 'Padaria & Cia');
  assert.equal(result.rows[0].amount_cents, 4590);
  assert.equal(result.accountInfo.accountId, '9999');
});

test('decodeStatementText: latin1 de banco BR vira acento certo', () => {
  const latin1 = new Uint8Array([...'Descrição;Valor\nEnergia elétrica;-10,00'].map(char => char.charCodeAt(0) & 0xff));
  assert.match(decodeStatementText(latin1), /Descrição/);
  assert.match(decodeStatementText(new TextEncoder().encode('Descrição')), /Descrição/);
});

test('CSV ; pt-BR: datas, valores com milhar/R$/parênteses e linha inválida', () => {
  const result = parseCsv([
    'Data;Histórico;Valor',
    '10/12/2026;Energia elétrica;-180,00',
    '05/12/2026;Salário;R$ 4.200,00',
    '11-12-2026;Tarifa;(12,50)',
    '32/12/2026;Data quebrada;-1,00',
    '11/12/2026;Sem valor;',
  ].join('\n'));
  assert.equal(result.rows.length, 3);
  assert.deepEqual(result.rows.map(row => row.amount_cents), [18000, 420000, 1250]);
  assert.deepEqual(result.rows.map(row => row.kind), ['expense', 'income', 'expense']);
  assert.equal(result.errors.length, 2);
});

test('CSV , en: cabeçalho inglês e valor 1234.56', () => {
  const result = parseCsv('Date,Description,Amount\n2026-12-10,"Coffee, large",-12.50\n2026-12-05,Paycheck,"1,234.56"');
  assert.equal(result.rows.length, 2);
  assert.equal(result.rows[0].description, 'Coffee, large');
  assert.equal(result.rows[1].amount_cents, 123456);
  assert.equal(result.rows[1].kind, 'income');
});

test('CSV débito/crédito separados e coluna tipo', () => {
  const separate = parseCsv('Data;Descrição;Débito;Crédito\n10/12/2026;Mercado;250,00;\n05/12/2026;Pix recebido;;300,00');
  assert.deepEqual(separate.rows.map(row => [row.kind, row.amount_cents]), [['expense', 25000], ['income', 30000]]);
  const typed = parseCsv('Data;Descrição;Valor;Tipo\n10/12/2026;Mercado;250,00;D\n05/12/2026;Pix;300,00;Crédito');
  assert.deepEqual(typed.rows.map(row => row.kind), ['expense', 'income']);
});

test('CSV sem cabeçalho reconhecível: erro claro, sem adivinhar', () => {
  assert.throws(() => parseCsv('10/12/2026;Mercado;-250,00'), /cabeçalho/);
  assert.throws(() => parseStatement('qualquer coisa', 'extrato.ofx'), /STMTTRN/);
});

test('parseImportAmount: formatos pt/en e ambíguo por locale', () => {
  assert.equal(parseImportAmount('1.234,56'), 123456);
  assert.equal(parseImportAmount('-45,90'), -4590);
  assert.equal(parseImportAmount('1234.56', 'en'), 123456);
  assert.equal(parseImportAmount('1.234', 'pt'), 123400);
  assert.equal(parseImportAmount('1.234', 'en'), 123);
  assert.equal(parseImportAmount('abc'), null);
});

const existingBase = [
  { account_id: 'acc-1', category_id: 'cat-energia', kind: 'expense', description: 'Energia elétrica', amount_cents: 18000, occurred_on: '2026-12-10', source: 'ofx', external_key: 'ofx:acc-1:fit-1' },
  { account_id: 'acc-1', category_id: 'cat-mercado', kind: 'expense', description: 'Mercado Bom Preço', amount_cents: 25000, occurred_on: '2026-11-20', source: 'manual', external_key: null },
  { account_id: 'acc-1', category_id: 'cat-mercado', kind: 'expense', description: 'mercado bom preco', amount_cents: 31000, occurred_on: '2026-11-25', source: 'manual', external_key: null },
  { account_id: 'acc-1', category_id: 'cat-outra', kind: 'expense', description: 'Mercado Bom Preço', amount_cents: 9900, occurred_on: '2026-11-26', source: 'manual', external_key: null },
];

test('planImport: duplicado por FITID não selecionável; novo vem marcado', () => {
  const planned = planImport(parseOfx(OFX_SGML), existingBase, 'acc-1', []);
  assert.equal(planned[0].status, 'duplicate');
  assert.equal(planned[0].duplicateReason, 'external_key');
  assert.equal(planned[0].selectable, false);
  assert.equal(planned[0].selected, false);
  assert.equal(planned[1].status, 'new');
  assert.equal(planned[1].selected, true);
  assert.equal(planned[1].external_key, 'ofx:acc-1:fit-2');
});

test('planImport: duplicado por conteúdo com contagem e apelido de exibição', () => {
  const parsed = parseCsv('Data;Descrição;Valor\n10/12/2026;CEMIG DISTRIBUICAO;-180,00\n10/12/2026;CEMIG DISTRIBUICAO;-180,00');
  const aliases = [{ user_id: 'u', raw_description: 'CEMIG DISTRIBUICAO', alias: 'Energia elétrica' }];
  const planned = planImport(parsed, existingBase, 'acc-1', aliases);
  // Primeira: já existe igual (descrição de exibição bate com o histórico).
  assert.equal(planned[0].displayDescription, 'Energia elétrica');
  assert.equal(planned[0].status, 'duplicate');
  assert.equal(planned[0].duplicateReason, 'content');
  assert.equal(planned[0].selectable, true); // pode remarcar: pode ser legítima
  assert.equal(planned[0].selected, false);
  // Segunda: igual à outra linha do arquivo, desmarcada por padrão.
  assert.equal(planned[1].status, 'duplicate');
  assert.equal(planned[1].duplicateReason, 'file_content');
  assert.notEqual(planned[0].external_key, planned[1].external_key);
});

test('planImport: reimportar o mesmo CSV marca tudo como já importado', () => {
  const parsed = parseCsv('Data;Descrição;Valor\n10/12/2026;Mercado;-250,00\n05/12/2026;Salário;4200,00');
  const first = planImport(parsed, [], 'acc-1', []);
  const afterImport = first.map(row => ({
    account_id: 'acc-1', category_id: row.category_id, kind: row.kind,
    description: row.displayDescription, amount_cents: row.amount_cents,
    occurred_on: row.occurred_on, source: 'csv', external_key: row.external_key,
  }));
  const second = planImport(parsed, afterImport, 'acc-1', []);
  assert.ok(second.every(row => row.status === 'duplicate' && !row.selected && !row.selectable));
  assert.equal(summarizeImport(second).selectedCount, 0);
});

test('planImport: FITID repetido dentro do arquivo é duplicado', () => {
  const parsed = parseOfx(OFX_SGML.replace('fit-2', 'fit-1'));
  const planned = planImport(parsed, [], 'acc-1', []);
  assert.equal(planned[1].duplicateReason, 'file_fitid');
  assert.equal(planned[1].selectable, false);
});

test('planImport: categoria sugerida pela mais usada no histórico', () => {
  const parsed = parseCsv('Data;Descrição;Valor\n12/12/2026;MERCADO BOM PREÇO;-400,00');
  const planned = planImport(parsed, existingBase, 'acc-1', []);
  assert.equal(planned[0].category_id, 'cat-mercado');
  assert.equal(planned[0].categorySource, 'history');
  const semHistorico = planImport(parseCsv('Data;Descrição;Valor\n12/12/2026;Loja nova;-10,00'), existingBase, 'acc-1', []);
  assert.equal(semHistorico[0].category_id, null);
});

test('summarizeImport: totais só do selecionado', () => {
  const planned = planImport(parseOfx(OFX_SGML), existingBase, 'acc-1', []);
  const summary = summarizeImport(planned);
  assert.deepEqual(
    [summary.total, summary.newCount, summary.duplicateCount, summary.selectedCount, summary.incomeCents, summary.expenseCents],
    [2, 1, 1, 1, 420000, 0],
  );
});
