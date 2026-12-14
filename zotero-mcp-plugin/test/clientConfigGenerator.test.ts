/**
 * Tests for the client configuration the preferences pane generates.
 */

import { expect } from "chai";
import { ClientConfigGenerator } from "../src/modules/clientConfigGenerator";

describe("ClientConfigGenerator: Claude Code", function () {
  it("generates the HTTP server entry Claude Code reads", function () {
    const config = JSON.parse(
      ClientConfigGenerator.generateConfig("claude-code", 23120),
    );
    expect(config).to.deep.equal({
      mcpServers: {
        "zotero-mcp": {
          type: "http",
          url: "http://127.0.0.1:23120/mcp",
        },
      },
    });
  });

  it("uses the configured port in the config and the add command", function () {
    const config = JSON.parse(
      ClientConfigGenerator.generateConfig("claude-code", 40000),
    );
    expect(config.mcpServers["zotero-mcp"].url).to.equal(
      "http://127.0.0.1:40000/mcp",
    );
    expect(
      ClientConfigGenerator.getInstructions("claude-code", 40000).join("\n"),
    ).to.include(
      "claude mcp add --transport http zotero-mcp http://127.0.0.1:40000/mcp",
    );
  });
});
