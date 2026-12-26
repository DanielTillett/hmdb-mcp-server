#!/usr/bin/env node
/**
 * HMDB (Human Metabolome Database) MCP Server
 * Single-tool server providing access to HMDB metabolite data
 * including chemical properties, spectra, pathways, diseases,
 * and concentration data.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema, } from '@modelcontextprotocol/sdk/types.js';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import { XMLValidator } from 'fast-xml-parser';
import axios from 'axios';
import * as cheerio from 'cheerio/slim';
// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function txt(data) {
    return {
        content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
    };
}
function err(msg) {
    return {
        content: [{ type: 'text', text: JSON.stringify({ error: msg }) }],
        isError: true,
    };
}
const api = axios.create({
    baseURL: 'https://hmdb.ca',
    timeout: 45000,
    maxRedirects: 5,
    responseType: 'text',
    headers: {
        'User-Agent': 'HMDB-MCP-Server/1.0.0 (scientific-research)',
        Accept: 'application/xml, text/html',
    },
});
const idPattern = /^HMDB(\d{5}|\d{7})$/i;
function accession(raw) {
    const match = idPattern.exec(raw.trim());
    if (!match || !Number(match[1]))
        throw new Error('Expected HMDB followed by five or seven digits');
    return 'HMDB' + match[1].padStart(7, '0');
}
function checkPage(data) {
    if (typeof data !== 'string' || !data.trim())
        throw new Error('HMDB returned an empty or invalid response');
    if (/<title[^>]*>\s*(?:just a moment|access denied|attention required)|id=["']challenge-form/i.test(data))
        throw new Error('HMDB requires interactive verification');
}
function field(node, key) {
    return node.children(key).first().text().trim() || null;
}
function fields(node, keys) {
    return Object.fromEntries(keys.map((key) => [key, field(node, key)]));
}
async function record(method, raw) {
    const id = accession(raw);
    const { data } = await api.get(`/metabolites/${id}.xml`);
    checkPage(data);
    if (/<!DOCTYPE|<html\b/i.test(data) || XMLValidator.validate(data) !== true)
        throw new Error('HMDB returned invalid metabolite XML');
    const $ = cheerio.load(data, { xml: true });
    const root = $.root().children();
    const m = root.is('hmdb')
        ? root.children('metabolite')
        : root.filter('metabolite');
    if (root.length !== 1 ||
        m.length !== 1 ||
        !field(m, 'name') ||
        !field(m, 'accession'))
        throw new Error('Expected one HMDB metabolite with accession and name');
    const primary = accession(field(m, 'accession'));
    const secondary = m
        .find('secondary_accessions > accession')
        .toArray()
        .some((el) => {
        const value = $(el).text().trim();
        return idPattern.test(value) && accession(value) === id;
    });
    if (id !== primary && !secondary)
        throw new Error('HMDB returned a different accession');
    const base = {
        hmdb_id: primary,
        name: field(m, 'name'),
        ...(primary !== id ? { requested_id: id } : {}),
    };
    function rows(selector, keys, withRefs = false) {
        return m
            .find(selector)
            .toArray()
            .map((el) => {
            const node = $(el);
            return {
                ...fields(node, keys),
                ...(withRefs
                    ? {
                        references: node
                            .find('references > reference')
                            .toArray()
                            .map((item) => fields($(item), ['reference_text', 'pubmed_id'])),
                    }
                    : {}),
            };
        });
    }
    if (method === 'get_metabolite_concentrations') {
        const common = [
            'biospecimen',
            'concentration_value',
            'concentration_units',
        ];
        return {
            ...base,
            normal_concentrations: rows('normal_concentrations > concentration, normal_concentration', [...common, 'subject_age', 'subject_sex', 'subject_condition'], true),
            abnormal_concentrations: rows('abnormal_concentrations > concentration, abnormal_concentration', [...common, 'patient_age', 'patient_sex', 'patient_information'], true),
        };
    }
    if (method === 'get_metabolite_spectra') {
        const ms = ['id', 'ionization_mode', 'collision_energy'];
        return {
            ...base,
            spectra: rows('spectra > spectrum', ['type', 'spectrum_id', 'nucleus', 'frequency', 'solvent'], true),
            ms_ms_spectra: rows('ms_ms_spectrum', ms),
            c_ms_spectra: rows('c_ms_spectrum', ms),
            note: `Spectral metadata only. See https://hmdb.ca/metabolites/${primary}#spectra`,
        };
    }
    const chemical = {
        ...fields(m, [
            'chemical_formula',
            'average_molecular_weight',
            'smiles',
            'inchi',
            'inchikey',
            'state',
        ]),
        monoisotopic_molecular_weight: field(m, 'monoisotopic_molecular_weight') ??
            field(m, 'monisotopic_molecular_weight'),
    };
    if (method === 'get_metabolite_properties') {
        const props = ['kind', 'value', 'source'];
        return {
            ...base,
            ...chemical,
            experimental_properties: rows('experimental_properties > property', props),
            predicted_properties: rows('predicted_properties > property', props),
        };
    }
    const diseases = rows('diseases > disease', ['name', 'omim_id'], true).filter((row) => row.name);
    if (method === 'get_metabolite_diseases')
        return { ...base, total_diseases: diseases.length, diseases };
    function locations(selector) {
        return [
            ...new Set(m
                .find(selector)
                .toArray()
                .map((el) => $(el).text().trim())
                .filter(Boolean)),
        ];
    }
    const context = {
        biofluid_locations: locations('biofluid_locations > biofluid, biospecimen_locations > biospecimen'),
        tissue_locations: locations('tissue_locations > tissue'),
        cellular_locations: locations('cellular_locations > cellular, cellular_locations > cellular_location'),
    };
    const pathways = rows('pathways > pathway', [
        'name',
        'smpdb_id',
        'kegg_map_id',
    ]).filter((row) => row.name);
    if (method === 'get_metabolite_pathways')
        return { ...base, ...context, pathways };
    const description = field(m, 'description');
    return {
        ...base,
        ...chemical,
        ...context,
        description: description && description.length > 1000
            ? description.slice(0, 1000) + '...'
            : description,
        taxonomy: fields(m.children('taxonomy'), [
            'kingdom',
            'super_class',
            'class',
            'sub_class',
            'direct_parent',
        ]),
        pathways: pathways.slice(0, 30),
        total_pathways: pathways.length,
        diseases: diseases.slice(0, 30),
        total_diseases: diseases.length,
    };
}
function displayedMass(value) {
    // Ignore combined formula/weight cells rather than guessing which number is the mass.
    const match = value.match(/^(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?(?:\s*Da)?$/i);
    if (!match)
        return null;
    const weight = Number(match[1].replaceAll(',', '') + '.' + (match[2] ?? ''));
    if (!Number.isFinite(weight))
        return null;
    const rounding = 0.5 * 10 ** -(match[2]?.length ?? 0);
    return { weight, rounding };
}
async function search(args) {
    const mass = args.mass;
    const tolerance = args.tolerance ?? 0.05;
    const query = args.query?.trim();
    const page = args.page ?? 1;
    const limit = args.limit ?? 25;
    const range = mass === undefined
        ? null
        : {
            query_from: Math.max(0, mass - tolerance),
            query_to: mass + tolerance,
        };
    if (range && !Number.isFinite(range.query_to))
        throw new Error('Invalid mass range');
    const { data } = await api.get(range ? '/structures/search/metabolites/mass' : '/unearth/q', {
        params: range
            ? { ...range, search_type: 'monoisotopic', commit: 'Search', page }
            : { query, searcher: 'metabolites', page },
    });
    checkPage(data);
    const $ = cheerio.load(data);
    $('script,style').remove();
    const body = $.root().text().replace(/\s+/g, ' ');
    const display = body.match(/displaying metabolites\s+([\d,]+)\s*[-–]\s*([\d,]+)\s+of\s+([\d,]+)\s+in total/i);
    const count = display?.[3] ?? body.match(/returned\s+([\d,]+)\s+results?\b/i)?.[1];
    const parseCount = (text) => Number(text.replaceAll(',', ''));
    const total = count ? parseCount(count) : null;
    const next = total !== 0 &&
        $('a[rel="next"],li.next:not(.disabled) a,a.next_page').length > 0;
    $('nav,footer,aside,.pagination,.popular,.suggestions').remove();
    const results = new Map();
    const links = $('a[href*="/metabolites/HMDB"]');
    for (const el of total === 0 ? [] : links.toArray()) {
        const link = $(el);
        const match = link
            .attr('href')
            ?.match(/^(?:https?:\/\/(?:www\.)?hmdb\.ca)?\/metabolites\/(HMDB\d{5}(?:\d{2})?)\/?(?:\?.*)?$/i);
        if (!match)
            continue;
        const row = link.closest('tr');
        const card = link.closest('.result, .search-result, .result-item, .unearth-search-hit, .search-hit, .media, .results > li, .search-results > li, .unearth-results > li, .hit, .metabolite-result');
        if (!row.length && !card.length)
            continue;
        const hmdb_id = accession(match[1]);
        const cells = row.children('td');
        const headings = row
            .closest('table')
            .find('tr')
            .first()
            .children('th')
            .toArray()
            .map((node) => $(node).text().trim());
        if (!card.length &&
            total === null &&
            !headings.some((h) => /HMDB|metabolite|monoisotopic|exact mass/i.test(h)))
            continue;
        const col = (pattern) => {
            const i = headings.findIndex((h) => pattern.test(h));
            return i < 0 ? '' : cells.eq(i).text().trim();
        };
        const label = link.text().trim();
        const name = col(/^(?:common |metabolite )?name$/i) ||
            card.find('.name, .metabolite-name').first().text().trim() ||
            (label &&
                !idPattern.test(label) &&
                !/^(?:view(?: details)?|details)$/i.test(label)
                ? label
                : null);
        const value = displayedMass(col(/monoisotopic|exact mass/i));
        const prior = results.get(hmdb_id);
        if (value && range) {
            const { weight, rounding } = value;
            const outside = Math.max(range.query_from - weight, weight - range.query_to);
            if (outside > rounding + Number.EPSILON * weight)
                throw new Error('Unexpected HMDB mass result outside requested range');
            results.set(hmdb_id, {
                hmdb_id,
                name: name || prior?.name || null,
                monoisotopic_molecular_weight: weight,
                ...(outside > 0 ? { display_rounded: true } : {}),
            });
        }
        else if (!prior || (!prior.name && name))
            results.set(hmdb_id, { ...prior, hmdb_id, name });
    }
    const empty = total === 0 ||
        /\bno (?:matching )?(?:metabolites|results|matches) (?:were )?found\b/i.test(body);
    if (!results.size && (!empty || total))
        throw new Error('Unrecognised HMDB search response or unavailable page');
    if (total !== null && total < results.size)
        throw new Error('Inconsistent HMDB search result count');
    if (display &&
        results.size &&
        results.size !== parseCount(display[2]) - parseCount(display[1]) + 1)
        throw new Error('Incomplete HMDB search page');
    const more = next ||
        (display && total !== null
            ? parseCount(display[2]) < total
            : page === 1 && total !== null && results.size < total);
    return {
        ...(range
            ? {
                query_mass: mass,
                tolerance,
                tolerance_units: 'Da',
                mass_type: 'monoisotopic',
            }
            : { query }),
        page,
        total_results: total ?? (results.size ? null : 0),
        page_results: results.size,
        returned: Math.min(limit, results.size),
        // limit trims this provider page, it does not change provider page boundaries.
        ...(results.size > limit && {
            continuation: { page, limit: results.size, skip_already_returned: limit },
        }),
        truncated: results.size > limit,
        has_more: more,
        results: [...results.values()].slice(0, limit),
    };
}
const METHODS = [
    'get_metabolite',
    'search_metabolites',
    'get_metabolite_properties',
    'get_metabolite_spectra',
    'get_metabolite_pathways',
    'get_metabolite_diseases',
    'get_metabolite_concentrations',
    'search_by_mass',
];
const methodRules = METHODS.map((method) => {
    const required = method === 'search_by_mass'
        ? 'mass'
        : method === 'search_metabolites'
            ? 'query'
            : 'hmdb_id';
    const allowed = ['method', required];
    if (required !== 'hmdb_id')
        allowed.push('limit', 'page');
    if (required === 'mass')
        allowed.push('tolerance');
    return {
        if: { required: ['method'], properties: { method: { const: method } } },
        then: {
            required: ['method', required],
            properties: Object.fromEntries(allowed.map((key) => [key, {}])),
            additionalProperties: false,
        },
    };
});
const schema = {
    type: 'object',
    required: ['method'],
    additionalProperties: false,
    properties: {
        method: { type: 'string', enum: [...METHODS] },
        hmdb_id: {
            type: 'string',
            pattern: '^\\s*[Hh][Mm][Dd][Bb](?:[0-9]{5}|[0-9]{7})\\s*$',
            description: 'HMDB accession such as HMDB0000001 or HMDB00001.',
        },
        query: {
            type: 'string',
            pattern: '\\S',
            maxLength: 500,
            description: 'Metabolite name or keyword.',
        },
        mass: {
            type: 'number',
            exclusiveMinimum: 0,
            description: 'Neutral monoisotopic mass in Da.',
        },
        tolerance: {
            type: 'number',
            minimum: 0,
            description: 'Absolute tolerance in Da on each side of mass. Default 0.05.',
        },
        limit: {
            type: 'integer',
            minimum: 1,
            maximum: 100,
            description: 'Maximum items from the requested page. Default 25.',
        },
        page: {
            type: 'integer',
            minimum: 1,
            maximum: Number.MAX_SAFE_INTEGER,
            description: 'One-based HMDB results page. Default 1.',
        },
    },
};
const check = new AjvJsonSchemaValidator().getValidator({
    ...schema,
    allOf: methodRules,
});
const server = new Server({ name: 'hmdb-server', version: '1.0.0' }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
        {
            name: 'hmdb_data',
            description: 'Read HMDB records. All get methods require hmdb_id. For search_metabolites use query. For search_by_mass use mass and optional tolerance. Both searches accept page and limit. Spectra are metadata only.',
            inputSchema: schema,
            _meta: { methodRules },
        },
    ],
}));
server.setRequestHandler(CallToolRequestSchema, async (request) => {
    if (request.params.name !== 'hmdb_data')
        return err('Unknown tool');
    const args = request.params.arguments ?? {};
    const validation = check(args);
    if (!validation.valid)
        return err(validation.errorMessage);
    try {
        return txt(args.hmdb_id
            ? await record(args.method, args.hmdb_id)
            : await search(args));
    }
    catch (error) {
        if (axios.isAxiosError(error)) {
            const status = error.response?.status;
            if (status === 403)
                return err('HMDB returned HTTP 403. Interactive verification may be required.');
            if (status === 404 && args.hmdb_id)
                return err('HMDB metabolite not found');
            if (status)
                return err(`HMDB request failed (HTTP ${status})`);
            return err(`HMDB request failed (${error.code ?? 'network error'})`);
        }
        return err(error instanceof Error ? error.message : 'Invalid HMDB response');
    }
});
await server.connect(new StdioServerTransport());
