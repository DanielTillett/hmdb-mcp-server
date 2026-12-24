import axios from 'axios';
import assert from 'node:assert/strict';

const xml = `<?xml version="1.0"?>
<hmdb xmlns="http://www.hmdb.ca"><metabolite>
<accession>HMDB0000001</accession><secondary_accessions><accession>HMDB00002</accession></secondary_accessions>
<name>Example &amp; Co</name><description><![CDATA[Example <A>]]></description>
<monisotopic_molecular_weight>100.000</monisotopic_molecular_weight>
<taxonomy><class>First</class></taxonomy>
<experimental_properties><property><kind>state</kind><value>measured</value></property></experimental_properties>
<predicted_properties><property><kind>state</kind><value>predicted</value></property></predicted_properties>
<biological_properties>
<cellular_locations><cellular>Location</cellular></cellular_locations>
<biospecimen_locations><biospecimen>Specimen A</biospecimen></biospecimen_locations>
<tissue_locations><tissue>Tissue</tissue></tissue_locations>
<pathways><pathway><name>Example</name><smpdb_id>001</smpdb_id></pathway></pathways>
</biological_properties>
<spectra><spectrum><type>NMR</type><spectrum_id>00042</spectrum_id></spectrum></spectra>
<normal_concentrations><concentration><biospecimen>Specimen B</biospecimen><subject_age>&gt;18</subject_age><concentration_value>0</concentration_value></concentration></normal_concentrations>
<abnormal_concentrations><concentration><patient_information>Example</patient_information><concentration_value>5 - 10</concentration_value></concentration></abnormal_concentrations>
<diseases><disease><name>A</name><references><reference><pubmed_id>00123</pubmed_id></reference></references></disease><disease><name/></disease></diseases>
</metabolite></hmdb>`;

axios.defaults.adapter = async (config) => {
  const { url, params } = config;
  const ok = (data) => ({ data, status: 200, headers: {}, config });
  if (
    url === '/metabolites/HMDB0000001.xml' ||
    url === '/metabolites/HMDB0000002.xml' ||
    url === '/metabolites/HMDB0000003.xml'
  )
    return ok(xml);
  if (url === '/metabolites/HMDB0000004.xml')
    return ok('<metabolite><name>broken</metabolite>');
  if (url === '/metabolites/HMDB0000005.xml')
    return ok('<html>Maintenance</html>');
  if (url === '/metabolites/HMDB0000006.xml')
    return ok(
      '<metabolite><accession>HMDB0000006</accession><name>Other</name><monoisotopic_molecular_weight>12.345</monoisotopic_molecular_weight><biofluid_locations><biofluid>Fluid</biofluid></biofluid_locations></metabolite>',
    );
  if (url === '/metabolites/HMDB0000007.xml')
    throw new axios.AxiosError('Denied', 'ERR_BAD_REQUEST', config, null, {
      status: 403,
    });
  if (url === '/unearth/q') {
    assert.equal(params.searcher, 'metabolites');
    if (params.query === 'form')
      return ok(
        '<form><div class="search-result"><a href="/metabolites/HMDB00001">Example</a></div></form>',
      );
    if (params.query === 'popular' || params.query === 'zero')
      return ok(
        `<header>Searching metabolites returned ${params.query === 'zero' ? 0 : 25} results.</header><div class="popular"><a href="/metabolites/HMDB00002">Other</a></div>`,
      );
    if (params.query === 'empty')
      return ok('Searching metabolites for empty returned 0 results.');
    if (params.query === 'blocked')
      return ok('<title>Just a moment...</title>');
    if (params.query === 'unexpected')
      return ok(
        '<nav><a href="/metabolites/HMDB0000001">Example</a></nav><h1>Maintenance</h1>',
      );
    if (params.query === 'partial' || params.query === 'display')
      return ok(`Displaying metabolites 1 - 2 of 3 in total
 <div class="result"><a href="/metabolites/HMDB00001">Example</a></div>
 ${params.query === 'partial' ? '' : '<div class="result"><a href="/metabolites/HMDB00002">Other</a></div>'}`);
    if (params.query === 'suggestions')
      return ok(
        '<ul><li><a href="/metabolites/HMDB00001">Featured example</a></li></ul>',
      );
    if (params.query === 'missing')
      return ok('Searching metabolites for missing returned 25 results.');
    assert.equal(params.query, 'example');
    assert.equal(params.page, 2);
    return ok(`<nav><a href="/metabolites/HMDB00003">Home</a></nav>Searching metabolites for example returned 1,234 results.
 <div class="result"><a href="/metabolites/HMDB00001">HMDB00001</a><a href="/metabolites/HMDB0000001">Example &amp; Co</a></div>
 <div class="result"><a href="/metabolites/HMDB00002">Other</a></div><nav class="pagination"><a rel="next">Next</a></nav>`);
  }
  if (url === '/structures/search/metabolites/mass') {
    assert.equal(params.search_type, 'monoisotopic');
    assert.equal(params.page, 1);
    if (params.query_from > 150) {
      const value =
        params.query_from < 200
          ? '180.0634'
          : params.query_from < 1000
            ? 'C8H10 600.1 / 600.0634'
            : '1,045.5345';
      return ok(
        `<table><tr><th>HMDB ID</th><th>Monoisotopic mass</th></tr><tr><td><a href="/metabolites/HMDB00001">Example</a></td><td>${value}</td></tr></table>`,
      );
    }
    if (params.query_from === 120)
      return ok(
        '<table><tr><th>HMDB ID</th><th>Monoisotopic mass</th></tr><tr><td><a href="/metabolites/HMDB00001">Example</a></td><td>100</td></tr></table>',
      );
    if (params.query_from === 130)
      return ok('<a href="/metabolites/HMDB00001">Example</a>');
    assert.equal(params.query_from, params.query_to === 100 ? 100 : 99.95);
    return ok(
      `<table><tr><th>Common Name</th><th>HMDB ID</th><th>Monoisotopic mass</th></tr><tr><td>Example</td><td><a href="/metabolites/HMDB00001">HMDB00001</a></td><td>100 Da</td></tr></table>`,
    );
  }
  throw new Error('Unexpected HTTP request');
};
