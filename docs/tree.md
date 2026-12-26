# hhs-oig-exclusions-mcp-server - Directory Structure

Generated on: 2026-12-26 00:18:42

```text
hhs-oig-exclusions-mcp-server/
├── .claude-plugin/
│   └── plugin.json
├── .codex-plugin/
│   ├── mcp.json
│   └── plugin.json
├── .github/
│   ├── ISSUE_TEMPLATE/
│   │   ├── bug_report.yml
│   │   ├── config.yml
│   │   └── feature_request.yml
│   ├── workflows/
│   │   └── codeql.yml
│   ├── CODE_OF_CONDUCT.md
│   ├── CONTRIBUTING.md
│   ├── FUNDING.yml
│   └── SECURITY.md
├── .vscode/
│   ├── extensions.json
│   └── settings.json
├── changelog/
│   ├── 0.1.x/
│   ├── 0.2.x/
│   ├── 0.3.x/
│   └── template.md
├── docs/
│   └── design.md
├── framework-skills/
│   ├── add-app-tool/
│   │   └── SKILL.md
│   ├── add-prompt/
│   │   └── SKILL.md
│   ├── add-resource/
│   │   └── SKILL.md
│   ├── add-service/
│   │   └── SKILL.md
│   ├── add-skill/
│   │   └── SKILL.md
│   ├── add-test/
│   │   └── SKILL.md
│   ├── add-tool/
│   │   └── SKILL.md
│   ├── api-auth/
│   │   └── SKILL.md
│   ├── api-canvas/
│   │   └── SKILL.md
│   ├── api-config/
│   │   └── SKILL.md
│   ├── api-context/
│   │   └── SKILL.md
│   ├── api-errors/
│   │   └── SKILL.md
│   ├── api-linter/
│   │   └── SKILL.md
│   ├── api-mirror/
│   │   └── SKILL.md
│   ├── api-services/
│   │   ├── references/
│   │   │   ├── graph.md
│   │   │   ├── llm.md
│   │   │   └── speech.md
│   │   └── SKILL.md
│   ├── api-telemetry/
│   │   └── SKILL.md
│   ├── api-testing/
│   │   └── SKILL.md
│   ├── api-utils/
│   │   ├── references/
│   │   │   ├── formatting.md
│   │   │   ├── parsing.md
│   │   │   └── security.md
│   │   └── SKILL.md
│   ├── api-workers/
│   │   └── SKILL.md
│   ├── code-simplifier/
│   │   └── SKILL.md
│   ├── design-mcp-server/
│   │   └── SKILL.md
│   ├── field-test/
│   │   └── SKILL.md
│   ├── git-wrapup/
│   │   └── SKILL.md
│   ├── maintenance/
│   │   └── SKILL.md
│   ├── orchestrations/
│   │   ├── workflows/
│   │   │   ├── field-test-fix.md
│   │   │   ├── fix-wrapup-release.md
│   │   │   ├── greenfield-build.md
│   │   │   └── maintenance-release.md
│   │   └── SKILL.md
│   ├── polish-docs-meta/
│   │   ├── references/
│   │   │   ├── agent-protocol.md
│   │   │   ├── package-meta.md
│   │   │   ├── readme.md
│   │   │   └── server-json.md
│   │   └── SKILL.md
│   ├── release-and-publish/
│   │   └── SKILL.md
│   ├── release-pr-review/
│   │   └── SKILL.md
│   ├── report-issue-framework/
│   │   └── SKILL.md
│   ├── report-issue-local/
│   │   └── SKILL.md
│   ├── security-pass/
│   │   └── SKILL.md
│   ├── setup/
│   │   └── SKILL.md
│   ├── techniques/
│   │   ├── references/
│   │   │   └── outline-on-overflow.md
│   │   └── SKILL.md
│   └── tool-defs-analysis/
│       └── SKILL.md
├── scripts/
│   ├── build-changelog.ts
│   ├── build.ts
│   ├── check-dependency-specifiers.ts
│   ├── check-docs-sync.ts
│   ├── check-framework-antipatterns.ts
│   ├── check-skill-versions.ts
│   ├── check-skills-sync.ts
│   ├── clean-mcpb.ts
│   ├── clean.ts
│   ├── devcheck.ts
│   ├── install-otel.ts
│   ├── lint-mcp.ts
│   ├── lint-packaging.ts
│   ├── list-skills.ts
│   ├── prune-musl-packages.ts
│   ├── release-github.ts
│   └── tree.ts
├── skills/
│   └── hhs-oig-exclusions-guide/
│       └── SKILL.md
├── src/
│   ├── cli/
│   │   └── mirror.ts
│   ├── config/
│   │   ├── screening-privacy.ts
│   │   └── server-config.ts
│   ├── mcp-server/
│   │   ├── prompts/
│   │   │   └── definitions/
│   │   ├── resources/
│   │   │   └── definitions/
│   │   └── tools/
│   │       ├── definitions/
│   │       │   ├── list-reference.tool.ts
│   │       │   ├── screen-identifier.tool.ts
│   │       │   ├── screen-name.tool.ts
│   │       │   ├── search-exclusions.tool.ts
│   │       │   └── search-reinstatements.tool.ts
│   │       ├── discovery-input.ts
│   │       ├── exclusion-schema.ts
│   │       └── private-input.ts
│   ├── services/
│   │   ├── leie/
│   │   │   ├── authority-reference.ts
│   │   │   ├── discovery-filters.ts
│   │   │   ├── identifier.ts
│   │   │   ├── jaro-winkler.ts
│   │   │   ├── list-reference.ts
│   │   │   ├── name-index.ts
│   │   │   ├── normalize-name.ts
│   │   │   ├── response.ts
│   │   │   ├── screen-identifier.ts
│   │   │   ├── screen-name.ts
│   │   │   ├── search-exclusions.ts
│   │   │   ├── search-reinstatements.ts
│   │   │   └── state.ts
│   │   └── mirror/
│   │       ├── exclusion-id.ts
│   │       ├── leie-csv.ts
│   │       ├── leie-date.ts
│   │       ├── leie-source.ts
│   │       ├── mirror-schema.ts
│   │       ├── mirror-store.ts
│   │       ├── mirror-types.ts
│   │       ├── publish-additions.ts
│   │       ├── publish-snapshot.ts
│   │       ├── refresh-error.ts
│   │       ├── refresh-mirror.ts
│   │       ├── scheduled-refresh.ts
│   │       ├── serving-mirror.ts
│   │       ├── snapshot-reader.ts
│   │       └── sqlite.ts
│   └── index.ts
├── tests/
│   ├── config/
│   │   └── server-config.test.ts
│   ├── fuzz/
│   ├── helpers/
│   │   └── synthetic-leie.ts
│   ├── integration/
│   │   ├── screening-catalog.test.ts
│   │   ├── screening-privacy.test.ts
│   │   └── startup-config.test.ts
│   ├── mcp-server/
│   │   ├── additions-contract.test.ts
│   │   ├── discovery-contract.test.ts
│   │   ├── grouped-discovery.test.ts
│   │   ├── reference-discovery.test.ts
│   │   └── screening-contract.test.ts
│   ├── mirror/
│   │   ├── leie-source.test.ts
│   │   └── refresh-mirror.test.ts
│   ├── prompts/
│   ├── resources/
│   ├── services/
│   │   └── leie/
│   │       ├── authority-reference.test.ts
│   │       ├── normalize-name.test.ts
│   │       └── response.test.ts
│   ├── smoke/
│   └── tools/
├── .dockerignore
├── .env.example
├── .gitattributes
├── .gitignore
├── .mcpbignore
├── AGENTS.md
├── biome.json
├── bun.lock
├── bunfig.toml
├── CHANGELOG.md
├── CLAUDE.md
├── devcheck.config.json
├── Dockerfile
├── LICENSE
├── manifest.json
├── mcp.json
├── package.json
├── plugin.json
├── README.md
├── server.json
├── tsconfig.build.json
├── tsconfig.json
├── tsconfig.scripts.json
└── vitest.config.ts
```

_Note: This tree excludes files and directories matched by .gitignore and default patterns._
