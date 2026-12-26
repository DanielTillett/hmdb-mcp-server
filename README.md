# HMDB MCP server

Search Human Metabolome Database records and inspect identifiers, properties and references.

HTTP 403 or a verification page means the provider denied the request. The offline tests use local records.

## Connect a client

Use Node.js 26 or later. Run these commands in the repository directory.

```sh
npm ci
npm test
```

Replace `/absolute/path/to` with the directory that contains your checkout. Add this entry to your client’s Model Context Protocol (MCP) configuration. The client starts the server over standard input and output.

```json
{
  "mcpServers": {
    "hmdb": {
      "command": "node",
      "args": [
        "/absolute/path/to/hmdb-mcp-server/build/index.js"
      ]
    }
  }
}
```

## Try a request

Select `hmdb_data` in your MCP client. Pass this JSON as the tool arguments.

```json
{
  "method": "get_metabolite",
  "hmdb_id": "HMDB0000122"
}
```

## Use with BioClaw

Set `HMDB_MCP_SERVER_PATH` in BioClaw’s `.env` to the absolute path of this checkout. Run `npm run test:metabolomics` from BioClaw to check the [whole suite](https://github.com/DanielTillett/bioclaw/blob/main/docs/servers.md). Prepare the other servers in the suite first.

## Operation reference

The server exposes 1 tool and 8 operations.

### `hmdb_data`

Pass one of these values in `method`. Use `tools/list` to check the input schema. Each row shows the other fields in one example request. A dash means the example used only `method`.

| Method | Example fields |
| --- | --- |
| `get_metabolite` | `hmdb_id` |
| `search_metabolites` | `query`, `limit`, `page` |
| `get_metabolite_properties` | `hmdb_id` |
| `get_metabolite_spectra` | `hmdb_id` |
| `get_metabolite_pathways` | `hmdb_id` |
| `get_metabolite_diseases` | `hmdb_id` |
| `get_metabolite_concentrations` | `hmdb_id` |
| `search_by_mass` | `mass` |

## Reading the results

The `hmdb_data` tool reads public Human Metabolome Database records. Include `method` on every call. The six `get_metabolite` methods accept only `hmdb_id` alongside `method`. Use an accession such as `HMDB0000001` or `HMDB00001`. A recognised secondary accession returns the primary `hmdb_id` and a separate `requested_id`.

| Method | Result |
| --- | --- |
| `get_metabolite` | Record summary with up to 1,000 description characters and 30 entries each for pathways and diseases. Use the dedicated methods for complete lists. |
| `get_metabolite_properties` | Chemical identifiers and separate experimental and predicted properties |
| `get_metabolite_spectra` | Spectral references and available metadata |
| `get_metabolite_pathways` | Pathways and reported locations |
| `get_metabolite_diseases` | Named associations and references |
| `get_metabolite_concentrations` | Normal and abnormal observations with units and context |
| `search_metabolites` | [Text search](https://hmdb.ca/textquery) using `query` |
| `search_by_mass` | [Neutral monoisotopic mass search](https://hmdb.ca/structures/search/metabolites/mass) using `mass` and optional absolute `tolerance` in Da on either side (default 0.05, zero allowed) |

## Search and compatibility

Searches accept `page` (one-based, default 1) and `limit` (1–100, default 25). Each call reads one HMDB page. `total_results` is the reported site count or null when unknown. `page_results` counts unique accessions on this page. `returned` and `truncated` describe the local limit. `has_more` indicates a next-page link or a reported count that implies another page. Increase the limit to see the rest of a truncated page before advancing.

Mass searches now use a neutral mass interval. Convert observed ion m/z separately. The previous hard-coded adduct fields have been removed. A mass match alone cannot confirm identity. When a displayed mass falls just outside the interval but its rounding precision overlaps it, the result includes `display_rounded: true`. Combined or ambiguous mass cells leave the mass unset. When HMDB supplies no compound name or mass, the result may contain only an accession and a null name. Use `get_metabolite_properties` to check the record.

XML measurements and identifiers retain their original text. References are arrays of records with `reference_text` and `pubmed_id`. Missing sections return empty arrays. Unknown parameters, malformed records, verification pages and unrecognised search responses return MCP errors. The server cannot complete interactive verification.
