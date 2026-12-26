---
name: hhs-oig-exclusions-guide
description: Use the oig_* tools to screen a roster against the HHS OIG LEIE, review exclusion candidates, or monitor monthly additions and reinstatements. Check edition coverage, finish deferred entries and candidate pages, and route identity verification to OIG.
license: Apache-2.0
metadata:
  author: "cyanheads"
  version: "1.5"
---

## Scope

Use the keyless LEIE mirror for HHS Office of Inspector General exclusion screening and discovery across active exclusions and retained reinstatement supplements. Use the screening tools for identity candidates and discovery for counts and filtered lists. State Medicaid lists, SAM exclusions, and CMS actions outside the OIG feed require their own sources.

## Identifiers

- **NPI and UPIN** come from a trusted roster or a returned active or reinstatement row. Keep them as strings. Many LEIE rows lack these identifiers, so an exact lookup with no active match still warrants a name screen.
- **`exclusion_id`** comes from a returned active or reinstatement row. Look it up with `oig_screen_identifier`. Review every row it resolves to. If a held ID stops resolving after a correction or supplement expiry, rescreen the name.
- **`snapshot_id`** comes from a dataset result and identifies the mirror edition used for that call. Keep it with your evidence and use the preceding page's ID to continue discovery.

## Gates

- Check `oig_list_reference` → `mirror_status` for readiness. Check `list_as_of` (active-file publication date), `actions_through` (covered action month end), `reinstatement_coverage` (`from`–`through` supplement months searched by `oig_screen_name` and `oig_screen_identifier`), and `freshness_notice` on the results you rely on. A reinstatement published before `reinstatement_coverage.from` is not in this mirror. If an edition is unavailable or lacks the required coverage, report that limitation. Report an empty screen as no candidates in the named edition. Clearance requires a separate review.
- Treat strict, fuzzy, prefix, and exact identifier matches as candidates. Use the matching fields and corroboration to review each hit. A middle-name `initial_match` gives partial agreement. `not_on_file` and `not_supplied` provide no corroboration. State, NPI, birth year, and middle name can inform review without filtering or ranking the name results.
- Direct the reviewer to verify each candidate in the [official OIG Online Searchable Database](https://exclusions.oig.hhs.gov/) using SSN for an individual or EIN for an entity. Keep both identifiers out of chat, tool calls, and screening reports. Submit only the screening fields needed and keep row-level results within the screening workflow.
- Keep active rows and reinstatement evidence separate. Check the published effective date, including `future_effective`, before describing the timing of an exclusion. For a reinstatement, cite its effective date and retained supplement month and confirm current status with OIG. For a waiver, consult the official notice for program, service, and location limits before applying it. A statutory baseline does not determine the end date of a specific exclusion.

## Workflows

### Screen and reconcile a roster

1. Use `oig_screen_name` for whole first and last names or whole business names. Submit individual aliases, nicknames, and former names as separate entries; business entries with `dba`/`aka`/`fka` markers are screened under each name as well as the whole entry. If you supplied an `npi`, check `notice` for any off-page candidate offset(s) to fetch and review `npi_listings` when present for rows listed under another name alongside `hits` and `reinstated`. Use `oig_screen_identifier` for exact lookups. Individual prefix search requires a trusted full-detail installation. On a redacted mirror, recover from a partial name with the whole name or a supported identifier.
2. Resubmit each screening tool's `deferred` array unchanged until it is empty. Preserve `index` across calls and resolve or report every refused name and invalid identifier as unscreened.
3. For each name with a non-null `next_offset`, resubmit the original party with its roster index and the returned offset. Strict active hits appear on the first page. Later pages continue the fuzzy or prefix candidates, while reinstatement evidence is returned independently. For a business with aliases, review every page even after a low score. The whole entry and its split names take turns, so a closer match can follow. Compare each page's `snapshot_id` with the first page's ID. Restart that party at offset zero if the edition changes. If combining batches into a single-edition report, check the edition of every batch.
4. Report the coverage dates, completed and unresolved screens, and the candidates needing verification. Keep match evidence, active listing, reinstatement, and verified identity distinct.

### Monitor monthly additions and reinstatements

1. Get the retained `addition_months` from `oig_list_reference` → `mirror_status`. Use a listed month with `oig_search_exclusions` to find currently active rows unambiguously attributed to that month. Use effective-date filters when the question is when exclusions took effect. Totals for `added_in` and `group_by: ["added_in"]` omit rows since reinstated, removed, or corrected (a corrected row can remain active under updated fields); check `mirror_status.addition_months` for each month's published row count.
2. For reinstatements published in the same month, check `mirror_status.supplement_months` independently and pass a retained `supplement_month` to `oig_search_reinstatements`. To answer when reinstatements took effect, use `reinstated_from` and `reinstated_through`. Cite the source supplement and effective date for each row.
3. Resolve category labels and exclusion codes with `oig_list_reference` before filtering. Pass `dataset: "reinstatements"` for the retained vocabulary. Use `category_query` when you know only part of a label. Treat `addition_month_unavailable` and `supplement_month_unavailable` as missing coverage for their respective files. A covered month can have zero matches, and an active row can lack month attribution.
4. Continue with the same filters, the preceding page's `snapshot_id`, and `next_offset` until the offset is null. On `snapshot_changed`, discard partial results and restart at offset zero without the old ID. In redacted mode, browse pages show entities only. Use `individuals_total` and the result notice to distinguish withheld individuals from zero matches.
5. For a monthly count by authority, group active discovery by `["added_in", "exclusion_type"]` and retained discovery by `["supplement_month", "exclusion_type"]`. Compare months covered by both sources. Keep the unattributed active group (`added_in: null`) separate. A missing group in a covered month means zero matching rows. A month outside coverage has no established count.
