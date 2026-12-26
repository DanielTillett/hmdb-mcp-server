import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const client = new Client({ name: 'test', version: '1' });
before(async () => {
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['--import', './fixtures/api.js', 'build/index.js'],
    }),
  );
  const { tools } = await client.listTools();
  assert.equal(tools.length, 1);
});
after(() => client.close());

async function call(method, args) {
  const result = await client.callTool({
    name: 'hmdb_data',
    arguments: { method, ...args },
  });
  const text = result.content[0].text;
  if (result.isError) throw new Error(text);
  return JSON.parse(text);
}
const id = { hmdb_id: 'HMDB00001' };
test('normalises IDs, verifies aliases and decodes XML', async () => {
  const r = await call('get_metabolite', { hmdb_id: ' hmdb00002 ' });
  assert.equal(r.hmdb_id, 'HMDB0000001');
  assert.equal(r.requested_id, 'HMDB0000002');
  assert.equal(r.name, 'Example & Co');
  assert.equal(r.description, 'Example <A>');
  assert.equal(r.taxonomy.class, 'First');
  assert.deepEqual(r.biofluid_locations, ['Specimen A']);
  assert.equal(r.total_diseases, 1);
});
test('separates predicted properties from measurements and preserves mass precision', async () => {
  const r = await call('get_metabolite_properties', id);
  assert.deepEqual(
    r.experimental_properties.map((x) => x.value),
    ['measured'],
  );
  assert.deepEqual(
    r.predicted_properties.map((x) => x.value),
    ['predicted'],
  );
  assert.equal(r.monoisotopic_molecular_weight, '100.000');
  const s = await call('get_metabolite_properties', { hmdb_id: 'HMDB00006' });
  assert.equal(s.monoisotopic_molecular_weight, '12.345');
  assert.deepEqual(s.predicted_properties, []);
});
test('scopes concentration rows to their parent sections', async () => {
  const r = await call('get_metabolite_concentrations', id);
  assert.equal(r.normal_concentrations.length, 1);
  assert.equal(r.normal_concentrations[0].concentration_value, '0');
  assert.equal(r.normal_concentrations[0].subject_age, '>18');
  assert.equal(r.abnormal_concentrations.length, 1);
  assert.equal(r.abnormal_concentrations[0].patient_information, 'Example');
});
test('reads pathways and locations from both record layouts', async () => {
  const r = await call('get_metabolite_pathways', id);
  assert.deepEqual(r.cellular_locations, ['Location']);
  assert.deepEqual(r.tissue_locations, ['Tissue']);
  assert.equal(r.pathways[0].smpdb_id, '001');
  assert.deepEqual(
    (await call('get_metabolite_pathways', { hmdb_id: 'HMDB00006' }))
      .biofluid_locations,
    ['Fluid'],
  );
});
test('preserves spectral identifiers, named associations and structured references', async () => {
  const r = await call('get_metabolite_diseases', id);
  assert.equal(r.total_diseases, r.diseases.length);
  assert.equal(r.diseases[0].references[0].pubmed_id, '00123');
  assert.equal(
    (await call('get_metabolite_spectra', id)).spectra[0].spectrum_id,
    '00042',
  );
});
test('rejects wrong accessions, malformed XML, HTML and forbidden responses', async () => {
  for (const [n, re] of [
    [3, /different accession/],
    [4, /invalid metabolite XML/],
    [5, /invalid metabolite XML/],
    [7, /403/],
  ])
    await assert.rejects(
      call('get_metabolite', { hmdb_id: 'HMDB0000' + n }),
      re,
    );
});
test('deduplicates pages and distinguishes totals from returned records', async () => {
  const r = await call('search_metabolites', {
    query: 'example',
    page: 2,
    limit: 1,
  });
  assert.equal(r.total_results, 1234);
  assert.equal(r.page_results, 2);
  assert.equal(r.returned, 1);
  assert.equal(r.has_more, true);
  assert.deepEqual(r.continuation, { page: 2, limit: 2, skip_already_returned: 1 });
  assert.equal(r.truncated, true);
  assert.deepEqual(r.results, [
    { hmdb_id: 'HMDB0000001', name: 'Example & Co' },
  ]);
});
test('distinguishes no matches from a failed search', async () => {
  assert.equal(
    (await call('search_metabolites', { query: 'empty' })).total_results,
    0,
  );
  for (const query of ['blocked', 'unexpected', 'missing'])
    await assert.rejects(
      call('search_metabolites', { query }),
      /verification|Unrecognised/,
    );
});
test('uses the neutral mass interval including zero tolerance', async () => {
  for (const tolerance of [undefined, 0]) {
    const r = await call('search_by_mass', { mass: 100, tolerance });
    assert.equal(r.tolerance, tolerance ?? 0.05);
    assert.equal(r.results[0].name, 'Example');
    assert.equal(r.results[0].monoisotopic_molecular_weight, 100);
    assert.equal(r.total_results, null);
  }
});
test('enforces method-specific types, required arguments and limits', async () => {
  for (const [method, args] of [
    ['search_by_mass', { mass: 0 }],
    ['search_by_mass', { mass: 1, tolerance: -1 }],
    ['search_metabolites', { query: ' ' }],
    ['search_metabolites', { query: 'example', page: 0 }],
    ['search_metabolites', { query: 'example', limit: 101 }],
    ['get_metabolite', { ...id, limit: 2 }],
    ['get_metabolite', {}],
    ['get_metabolite', { hmdb_id: 'abc' }],
    ['get_metabolite', { hmdb_id: 'HMDB00000' }],
    ['unknown', id],
  ])
    await assert.rejects(call(method, args), /must|Expected/);
});

test('checks the displayed range and rejects partial search pages', async () => {
  const result = await call('search_metabolites', { query: 'display' });
  assert.equal(result.total_results, 3);
  assert.equal(result.has_more, true);
  await assert.rejects(
    call('search_metabolites', { query: 'partial' }),
    /Incomplete/,
  );
  await assert.rejects(
    call('search_metabolites', { query: 'suggestions' }),
    /Unrecognised/,
  );
});
test('rejects mass results outside the interval and unrelated links', async () => {
  await assert.rejects(
    call('search_by_mass', { mass: 120, tolerance: 0 }),
    /outside/,
  );
  await assert.rejects(
    call('search_by_mass', { mass: 130, tolerance: 0 }),
    /Unrecognised/,
  );
});

test('preserves form results and header counts without accepting suggested links', async () => {
  assert.equal(
    (await call('search_metabolites', { query: 'form' })).results[0].name,
    'Example',
  );
  assert.deepEqual(
    (await call('search_metabolites', { query: 'zero' })).results,
    [],
  );
  await assert.rejects(
    call('search_metabolites', { query: 'popular' }),
    /Unrecognised/,
  );
});
test('handles displayed precision and ambiguous mass cells', async () => {
  const point = await call('search_by_mass', {
    mass: 180.063388,
    tolerance: 0,
  });
  assert.equal(point.results[0].display_rounded, true);
  const grouped = await call('search_by_mass', { mass: 1045.5345 });
  assert.equal(grouped.results[0].monoisotopic_molecular_weight, 1045.5345);
  const combined = await call('search_by_mass', { mass: 600.0634 });
  assert.equal(combined.results[0].hmdb_id, 'HMDB0000001');
  assert.equal(combined.results[0].monoisotopic_molecular_weight, undefined);
});
test('reports only the missing method before checking method parameters', async () => {
  const response = await client.callTool({ name: 'hmdb_data', arguments: {} });
  assert.equal(response.isError, true);
  assert.match(response.content[0].text, /method/);
  assert.doesNotMatch(response.content[0].text, /query|mass|hmdb_id/);
});
