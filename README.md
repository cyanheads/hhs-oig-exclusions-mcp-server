<div align="center">
  <h1>@cyanheads/hhs-oig-exclusions-mcp-server</h1>
  <p><b>Screen providers and businesses against HHS OIG exclusions by name, NPI, or UPIN via MCP. STDIO or Streamable HTTP.</b></p>
</div>

<div align="center">

![Version](https://img.shields.io/badge/Version-0.1.0-blue.svg?style=flat-square) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![npm](https://img.shields.io/npm/v/@cyanheads/hhs-oig-exclusions-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/hhs-oig-exclusions-mcp-server)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

## Running the server

Requires Node.js 24 or later or Bun 1.4.4 or later.

```sh
npx -y @cyanheads/hhs-oig-exclusions-mcp-server
bunx @cyanheads/hhs-oig-exclusions-mcp-server
```

Set `MCP_TRANSPORT_TYPE=http` before running either command to use Streamable HTTP at `http://127.0.0.1:3010/mcp`.

## License

[Apache-2.0](./LICENSE)
