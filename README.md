<div align="center">
  <h1>@cyanheads/hhs-oig-exclusions-mcp-server</h1>
  <p><b>Screen people and businesses on the HHS OIG LEIE by name, NPI, or UPIN. Browse active exclusions and retained reinstatements via MCP. STDIO or Streamable HTTP.</b>
  <div>5 Tools • 1 Resource</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.3.5-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/hhs-oig-exclusions-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.4.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/hhs-oig-exclusions-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/hhs-oig-exclusions-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.0.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.4.4-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/hhs-oig-exclusions-mcp-server/releases/latest/download/hhs-oig-exclusions-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22hhs-oig-exclusions-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Fhhs-oig-exclusions-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

<div align="center">

**Public Hosted Server:** [https://hhs-oig-exclusions.caseyjhand.com/mcp](https://hhs-oig-exclusions.caseyjhand.com/mcp)

</div>

---

## Overview

The HHS Office of Inspector General's List of Excluded Individuals/Entities (LEIE), served from a local mirror of OIG's complete LEIE CSV and the linked monthly additions and reinstatement supplements. Screen a roster by name, NPI, or UPIN, browse active exclusions by state, category, exclusion type, effective date, or the month OIG added the row, browse retained reinstatements by supplement month or effective date, and check which edition the mirror holds. Runs as a stdio process, a local Streamable HTTP server, or the public hosted endpoint above. Coverage excludes state Medicaid lists, SAM exclusions, and CMS actions absent from the OIG feed. [OIG downloads and supplements](https://oig.hhs.gov/exclusions/leie-database-supplement-downloads/) · [OIG exclusions FAQ](https://oig.hhs.gov/faqs/exclusions-faq/)

A candidate or an empty result cannot establish identity or clearance. Screen personal aliases and former names as separate entries, verify a candidate's identity by SSN or EIN in the official [OIG Online Searchable Database](https://exclusions.oig.hhs.gov/), and keep SSNs and EINs out of tool inputs. [OIG Quick Tips](https://oig.hhs.gov/exclusions/leie-quick-tips-instructions/)

### Tools

| Tool | Description |
|:---|:---|
| `oig_screen_name` | Screen people and businesses by name, with match evidence and corroboration for each candidate |
| `oig_screen_identifier` | Look up exact NPIs, UPINs, or exclusion IDs returned by the server |
| `oig_search_exclusions` | Browse and count active exclusions by state, category, exclusion type, party type, effective date, and action month |
| `oig_search_reinstatements` | Browse and count retained reinstatements by supplement month, effective date, state, category, exclusion type, or party type |
| `oig_list_reference` | Read exclusion codes, category labels, reinstatement and waiver guidance, screening guidance, and mirror status |

### Resources

| Resource | Description |
|:---|:---|
| [LEIE screening and monitoring guide](./skills/hhs-oig-exclusions-guide/SKILL.md) | Follow a roster across batches and candidate pages, or review the additions and reinstatements OIG published in a covered month. Available at `skill://hhs-oig-exclusions-guide/SKILL.md`. |

## Capability reference

### `oig_screen_name` <sub>tool</sub>

- Strict business-name matching recognizes omitted interior connectors, joined or separated initials, and abbreviated or spelled-out trailing legal designations. Business entries carrying standalone alias markers (`dba`, `aka`, `fka`, `nka`, `t/a`, `doing business as`, `also known as`, `formerly known as`, `now known as`, `trading as`) are split before the 30-character cut and screened under the whole name and each side (with `notice` naming any split side that matched), and published `DBA` rows are indexed by side as well. Punctuation can surround the marker, and slashes can have spaces on either side (`Inc.dba`, `“DBA”`, `D / B / A`). If several listings share a comparison spelling, review each published row.
- Individual given-name matching strips leading courtesy titles (`DR`, `MR`, `MRS`, `MS`, `MISS`, `PROF`, `REV`, `FR`, `SR`, `SISTER`) from multi-token given names (keeping a standalone title such as `DR` intact and refusing title-only combinations) and compares all-initial `first_name` spellings across joined and spaced forms (`J.B.` ↔ `JB`, `RC` ↔ `R C`) in active and reinstatement lookups. Compound surnames compare whole names and distinctive parts while skipping common surname particles (`VAN`, `DE`, `LA`, `ST`, etc.) and single-letter tokens unless the other whole surname equals that token. When you supply several given names in `first_name`, `given_name_split` compares the remaining names to a published middle name (including an initial first token paired with a multi-character middle name), and a fuzzy `first_name_leading` hit uses the leading given name and surname when normalized `MIDNAME` is empty and the leading-token score beats the whole-field score. A multi-character `first_name` can also match a full `MIDNAME` as `first_name_from_middle` (ranked after every other fuzzy candidate when `FIRSTNAME` is a full name). In standard mode, an initials-only `first_name` or single-letter `last_name` appends a notice that rows published with full names cannot match.
- `parties` entries are `{ kind: "individual", first_name, last_name }` or `{ kind: "entity", name }`; optional `middle_name` and `birth_year` (individuals), `state`, and `npi` corroborate a hit without filtering or ranking it. When a supplied `npi` matches a name candidate on another page, `notice` names the offset(s) to fetch; when it is on file for active or reinstated rows that did not match by name on any page, those rows return in optional `npi_listings` (`{ exclusions, reinstated }`) on every page with an opening notice. Screens the first 25 and returns the rest in `deferred` with their original `index`. Pass `deferred` unchanged as the next call's `parties` to preserve those positions.
- Standard mode returns all strict hits on the first page and up to ten fuzzy hits per page. Individual prefix mode requires a full-detail mirror and accepts a first name, last name, or both. Pass a party's `next_offset` as that same party's `offset` until it is null. `total` counts all active name-match candidates. `fuzzy_capped` and `prefix_capped` indicate more candidates in their respective modes.
- Each entry is `screened` or `refused` with a typed reason. Hits carry the matching fields, mode, similarity where available, and per-field corroboration. For middle names, `initial_match` distinguishes an agreeing initial from a full-name match. Other outcomes are `match`, `mismatch`, `not_on_file`, and `not_supplied`. Exact name matches in the retained reinstatement supplements appear separately in `reinstated`, and top-level `reinstatement_coverage` (`{ from, through }`) states the first and last supplement months searched.

---

### `oig_screen_identifier` <sub>tool</sub>

- `identifiers` entries are `{ type, value }`: `npi` (ten digits with a valid CMS check digit), `upin` (five or six letters or digits), or `exclusion_id` (16 hexadecimal characters from an earlier result). Send values as strings to keep leading zeros. Looks up the first 100 and returns the rest in `deferred`. Pass `deferred` unchanged as the next call's `identifiers` to preserve roster positions.
- Each result's `status` is `listed`, `reinstated`, `not_found`, or `invalid`, with every matching active row in `exclusions` and supplement rows in `reinstated`. Top-level `reinstatement_coverage` (`{ from, through }`) states the first and last supplement months searched. Most LEIE rows carry no NPI or UPIN, so `not_found` and `reinstated` NPI/UPIN guidance directs you to screen the name with `oig_screen_name`
- One exclusion ID can cover several rows, and it can change after an OIG source correction or once its supplement leaves the mirror. If a held ID stops resolving, screen the name again

---

### `oig_search_exclusions` <sub>tool</sub>

- Combine `state` (US postal abbreviation), `category` (GENERAL or SPECIALTY), `exclusion_type`, `kind` (`individual` or `entity`), and inclusive `excluded_from` / `excluded_through` dates (YYYY-MM-DD). For a category longer than 20 characters, the first 20 characters with trailing spaces removed must equal a published label. Both discovery tools accept an authority's published code or unambiguous citation, including `1128b4`, `§ 1128(b)(4)`, and `42 U.S.C. 1320a-7(b)(4)`. Use `oig_list_reference` to resolve an `unknown_category` or `unknown_exclusion_type` in the selected dataset.
- Use `added_in` (`YYYY-MM`) to find current rows attributable to a retained monthly additions supplement. Totals for `added_in` and `group_by: ["added_in"]` count only active rows that still match an entry in a month's file—rows since reinstated, removed, or corrected are not counted, and the response `notice` reports the month's published count (or points to `mirror_status.addition_months` when grouping without an `added_in` filter). The effective date can fall in a different month. Choose a month from `oig_list_reference` → `mirror_status.addition_months`. A month outside that coverage returns `addition_month_unavailable`. Active records omit `added_in` when no retained supplement unambiguously identifies the row.
- `limit` defaults to 25 and caps at 100, newest effective date first. Pass `next_offset` and the preceding page's `snapshot_id` to continue. If the snapshot changes, the call fails as `snapshot_changed`; restart at offset zero without an ID. An empty page's `notice` says why: the offset is past the last row, every match is an individual withheld by redaction, or no row matches every filter
- `entities_total` and `individuals_total` count matches before paging. With default redaction, pages list entities only; individuals still count toward `individuals_total`, and name and identifier screening still return redacted individual candidates

---

### `oig_search_reinstatements` <sub>tool</sub>

- Choose `supplement_month` from `mirror_status.supplement_months` to find rows OIG published in that file. Use `reinstated_from` and `reinstated_through` for an inclusive window on the effective reinstatement date. These dates can fall outside the supplement month.
- Combine the date filters with `state`, `category`, `exclusion_type`, or `kind`. Use `oig_list_reference` with `dataset: "reinstatements"` for labels and codes in retained supplements. Each row links to its source file.
- Continue with the same filters, `next_offset`, and `snapshot_id`. Redacted pages list entities and count matching individuals. Verify a candidate’s identity and current status with OIG.
- Reinstatement rows on discovery and screening calls include published provider categories, identifiers, birth year, and location under the same redaction rules as active rows. Category-filtered discovery identifies the matching columns. Name screening reports how the supplied corroborating fields compare with the supplement.

**Counts by month and authority.** Pass `group_by: ["added_in", "exclusion_type"]` on active discovery, or use `supplement_month` on reinstatement discovery. Either key also works alone. Each group counts matching entities and individuals, including on redacted mirrors. An active month of `null` means no retained addition could be attributed. Follow `next_offset` to page through groups in the requested key order.

On grouped pages, `groups_total` counts all matching groups before pagination and `totalCount` counts the records in them. For example, five records under two authorities give `groups_total: 2` and `totalCount: 5` when grouping by authority, even with `limit: 1`. Ordinary row pages omit `groups_total` and report visible records in `totalCount`.

---

### `oig_list_reference` <sub>tool</sub>

| `topic` | Returns |
|:---|:---|
| `exclusion_types` | Published codes with authority, statutory scope and baseline period where known. |
| `categories` | Published GENERAL and SPECIALTY labels with counts per source column. Use `category_query` for a substring and `category_prefix` for a prefix. Both are case-insensitive and combine with AND. |
| `reinstatement_and_waiver` | Interpretation and official verification links for both forms of evidence. |
| `screening_guidance` | OIG verification, screening cadence, and coverage limits. |
| `mirror_status` | Readiness, coverage dates, row counts, retained additions and reinstatement months, and refresh status. |

- `categories` and `exclusion_types` default to active data. Select `dataset: "reinstatements"` for retained supplement counts and codes. Dataset-specific categories and retained codes require an imported edition. The default authority catalog and guidance remain available before import, and `mirror_status` reports `ready: false`.

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

LEIE-specific:

- Local SQLite mirror built and maintained by the `hhs-oig-exclusions-mirror` CLI (`init`, `refresh`, `verify`), so tool calls never contact OIG. Under HTTP the server re-checks OIG once a day after the first import; over stdio it serves the stored edition until the operator runs `refresh`
- Each refresh revalidates every file with conditional requests and publishes a complete edition in one SQLite transaction. An edition that changes mid-download is retried, an active file whose raw row count moves more than 2% from the held edition is refused, and a failed check keeps the last completed edition
- Name comparisons fold case, accents, non-NFKD Latin letters (`Đ`, `Ð`, `Ł`, `Ø`, `ß`, `Æ`, `Œ`, `Þ`, `ı`, `Ħ`, `Ŧ`), and apostrophe variants (including backtick, acute, prime, and ʻokina), strip leading courtesy titles and trailing generational suffixes on given names and business designations on entities, and use OIG's field widths (last name 20, first and middle 15, business 30 characters). Individual screening matches joined and spaced all-initial `FIRSTNAME` values in both directions, recognizes complete tokens in multi-word given names (`first_name_part`), compound surnames (skipping common particles and single-letter tokens unless matched by exact single-word equality), given names split across the published first and middle fields (including an initial first token paired with a multi-character middle name), and a supplied given name against a published `MIDNAME` (ranked behind other fuzzy candidates when `FIRSTNAME` is a full name). Fuzzy field comparisons use a Jaro–Winkler threshold of 0.88, with a separate rule for a matching first initial. Business names split `dba`/`aka`/`fka`/`nka`/`t/a` and spelled-out alias entries before the 30-character cut, allow an optional leading `THE`, match `&` with `AND`, and recognize dotted and spaced forms of trailing legal designations. For each business name, candidates containing every query word rank ahead of other fuzzy matches. For a split entry, the whole name and each side take turns contributing fuzzy candidates. Each row appears once with its strongest match evidence. A longer name beginning with a full-width published business name (or its rightmost split side) can return a strict `name_truncated` hit. This includes a published `LIMITED` followed by a longer designation in the query, or a cut-off `CORPORATION` supplied as `Corp`.
- Redaction on by default: the redacted mirror never stores a full birth date, street address, ZIP, or an individual's city (birth year, state, and a business's city remain), and results are redacted again when served. `OIG_REDACT_PII=false` selects a separate full-detail database. Screening inputs are scrubbed from logs by field name, and failed-call payload logging is forced off
- Exclusion codes decode to statute, description, statutory baseline period, and program scope, each with a source URL and marked `documented`, `interpreted`, or `unknown`; §1128 scope follows each row's effective date

Agent-friendly output:

- Edition on every dataset result: `list_as_of`, `actions_through`, `snapshot_id`, and `pii_redacted`, plus `reinstatement_coverage` (`{ from, through }`) on both screening tools and a `freshness_notice` when the last refresh failed or the expected monthly edition is overdue
- Screening returns evidence for review: `match` details on every hit, `future_effective` for an effective date still ahead, a `waiver` object or `null`, and reinstatement rows kept apart with their `supplement_month` and source URL. Every screen carries a `notice` or `guidance` string that points to OIG verification. Waiver fields and statutory periods alone cannot establish current eligibility ([OIG waivers](https://oig.hhs.gov/exclusions/waivers/) · [OIG exclusion authorities](https://oig.hhs.gov/exclusions/background-information-exclusion-authorities/))
- Graceful partial failure: entries past the batch size return in `deferred` with their original positions, and a bad entry gets its own `refused` row (typed `reason` plus recovery `notice`) or `invalid` identifier row (with `guidance`) while the rest of the batch completes. Mirror failures are typed (`mirror_not_ready`, `mirror_unavailable`, `snapshot_changed`) and carry a recovery hint

## Getting started

Connect to the hosted instance, no install:

```sh
claude mcp add --transport http hhs-oig-exclusions-mcp-server https://hhs-oig-exclusions.caseyjhand.com/mcp
```

Or run it locally. Requires Node.js 24+ or Bun 1.4.4+; no API key is needed. Initialize the mirror from a terminal before the first call, as the same user that launches your MCP client:

```sh
npx --yes --package @cyanheads/hhs-oig-exclusions-mcp-server hhs-oig-exclusions-mirror init
# or with Bun
bunx --bun --package @cyanheads/hhs-oig-exclusions-mcp-server hhs-oig-exclusions-mirror init
```

Then add it to Claude Code:

```sh
claude mcp add hhs-oig-exclusions-mcp-server -- npx -y @cyanheads/hhs-oig-exclusions-mcp-server
```

For other clients, add this to the MCP config file:

```json
{
  "mcpServers": {
    "hhs-oig-exclusions-mcp-server": {
      "command": "npx",
      "args": ["-y", "@cyanheads/hhs-oig-exclusions-mcp-server"]
    }
  }
}
```

The Claude Desktop bundle needs the same initialization first. Leave **Mirror directory** blank and **Redact personal information** at `true` for the defaults, or enter the absolute path and mode you gave the CLI.

Call `oig_list_reference` with `{"topic":"mirror_status"}` and confirm `ready: true` before screening. Rerun the CLI with `refresh` for a newer edition or `verify` to check the local snapshot without downloading. For Streamable HTTP, set `MCP_TRANSPORT_TYPE=http` and connect to `http://127.0.0.1:3010/mcp`. For Docker or a source build, see [Running the server](#running-the-server).

## Configuration

| Variable | Description | Default |
|:---|:---|:---|
| `OIG_MIRROR_DIR` | Mirror directory shared by the CLI and the server. The default is `hhs-oig-exclusions-mcp-server` under `~/Library/Caches` on macOS, `%LOCALAPPDATA%` (or `~/AppData/Local`) on Windows, and an absolute `$XDG_CACHE_HOME` (or `~/.cache`) elsewhere. A relative path resolves against each process's working directory, so use an absolute one. | OS user cache |
| `OIG_REDACT_PII` | `false`, `0`, `no`, `off`, `n`, or `disabled` (any case) selects the full-detail mirror for trusted local use, which needs its own `init`. An unrecognized value stops the server and the mirror CLI with an error. | `true` |
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http`. | `stdio` |
| `MCP_HTTP_HOST` | HTTP bind address. | `127.0.0.1` |
| `MCP_HTTP_PORT` | HTTP server port. | `3010` |
| `MCP_HTTP_ENDPOINT_PATH` | MCP endpoint path for HTTP. | `/mcp` |
| `MCP_SESSION_MODE` | HTTP session mode: `stateless`, `stateful`, or `auto`. | `stateless` |
| `MCP_AUTH_MODE` | Authentication: `none`, `jwt`, or `oauth`. | `none` |
| `MCP_LOG_LEVEL` | Log level (`debug`, `info`, `warning`, `error`, etc.). | `info` |
| `LOGS_DIR` | Directory for log files (Node.js only). | `<app-root>/logs` |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

See [`.env.example`](./.env.example) for every server setting and the common framework overrides.

Set the same `OIG_MIRROR_DIR` and `OIG_REDACT_PII` for the mirror CLI and the server. A client started outside your shell needs both in its server entry's `env` or the plugin settings:

```sh
export OIG_MIRROR_DIR="$HOME/leie-mirror"
export OIG_REDACT_PII=true
npx --yes --package @cyanheads/hhs-oig-exclusions-mcp-server hhs-oig-exclusions-mirror init
npx -y @cyanheads/hhs-oig-exclusions-mcp-server
```

On POSIX, the full-detail mirror refuses to open (`unsafe_mirror_permissions`) unless its directory and files are owned by the runtime user, grant no group or other access, and are not symlinks: keep the directory at `0700` and the database, refresh lock, and SQLite journal files at `0600`, under trusted parent directories. After a restore that changes ownership or modes, stop every mirror process, fix them on the real directory and files, then run `verify`. On Windows, restrict access with filesystem ACLs.

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Running the server

### Local development

Requires [Bun v1.4.4](https://bun.sh/) or higher (or Node.js v24+).

- **Clone and install**:

  ```sh
  git clone https://github.com/cyanheads/hhs-oig-exclusions-mcp-server.git
  cd hhs-oig-exclusions-mcp-server && bun install
  ```

- **Build, initialize the mirror, and run the production version**:

  ```sh
  # One-time build and import
  bun run rebuild
  bun run dist/cli/mirror.js init

  # Run the built server
  bun run start:http
  # or
  bun run start:stdio
  ```

- **Run checks and tests**:
  ```sh
  bun run devcheck  # Lints, formats, type-checks, and more
  bun run test      # Runs the test suite
  ```

### Docker

```sh
docker volume create hhs-oig-exclusions-mirror
docker run --rm -v hhs-oig-exclusions-mirror:/usr/src/app/.mirror \
  ghcr.io/cyanheads/hhs-oig-exclusions-mcp-server:latest bun run dist/cli/mirror.js init
docker run --rm -v hhs-oig-exclusions-mirror:/usr/src/app/.mirror \
  -p 127.0.0.1:3010:3010 ghcr.io/cyanheads/hhs-oig-exclusions-mcp-server:latest
```

The image defaults to HTTP transport, stateless session mode, the redacted mirror at `/usr/src/app/.mirror`, and logs to `/var/log/hhs-oig-exclusions-mcp-server`; the server is then at `http://127.0.0.1:3010/mcp`. Use the same named volume for every run; for a manual `refresh` or `verify`, replace `init` in the first command. To run it over stdio from an MCP client, use `"command": "docker"` with `"args": ["run", "-i", "--rm", "-v", "hhs-oig-exclusions-mirror:/usr/src/app/.mirror", "-e", "MCP_TRANSPORT_TYPE=stdio", "ghcr.io/cyanheads/hhs-oig-exclusions-mcp-server:latest"]`. For full-detail mode, pass `-e OIG_REDACT_PII=false` on every run; the image creates the mirror directory as `0700` for its `bun` user, so a bind mount or a volume carried over from an earlier image needs the ownership and modes described under [Configuration](#configuration). To build locally, `docker build -t hhs-oig-exclusions-mcp-server .`; OpenTelemetry peer dependencies are installed by default — build with `--build-arg OTEL_ENABLED=false` to omit them.

## Project structure

| Directory | Purpose |
|:---|:---|
| `src/index.ts` | `createApp()` entry point; schedules the daily mirror refresh under HTTP. |
| `src/cli/mirror.ts` | The `hhs-oig-exclusions-mirror` CLI: `init`, `refresh`, and `verify`. |
| `src/config` | `OIG_MIRROR_DIR` and `OIG_REDACT_PII` parsing, and the override that keeps failed-call payloads out of logs. |
| `src/mcp-server/tools` | Tool definitions (`*.tool.ts`) and their shared output schemas. |
| `src/services/leie` | Name and identifier screening, discovery, and reference data. |
| `src/services/mirror` | OIG downloads, CSV validation, and SQLite snapshot publishing. |
| `tests/` | Screening contract, mirror refresh, and stdio privacy tests. |

## Development guide

See [`CLAUDE.md`](./CLAUDE.md) for development guidelines and architectural rules. The short version:

- Handlers throw, framework catches — no `try/catch` in tool logic
- Use `ctx.log` for logging, `ctx.state` for storage
- Register new tools in the `createApp()` arrays in `src/index.ts`, and add any new input field that can identify a person to the sensitive-field list there
- Validate OIG rows on import → normalize → project to the output schema; never fabricate missing fields

## Contributing

Issues are welcome. Use synthetic or redacted names and identifiers, and run checks and tests before submitting:

```sh
bun run devcheck
bun run test
```

## License

This project is licensed under the Apache 2.0 License. See the [LICENSE](./LICENSE) file for details.
