#!/usr/bin/env bun
/**
 * Renders the Homebrew formula for a release from its SHA256SUMS file.
 *
 * Usage: bun scripts/render-formula.ts <version> <SHA256SUMS> > t3-tui.rb
 */
import { readFileSync } from "node:fs";

const [version, sumsPath] = process.argv.slice(2);
if (!version || !sumsPath) {
  console.error("Usage: bun scripts/render-formula.ts <version> <SHA256SUMS>");
  process.exit(1);
}

const sums = new Map<string, string>();
for (const line of readFileSync(sumsPath, "utf8").split("\n")) {
  const match = /^([0-9a-f]{64})\s+\*?(\S+)$/.exec(line.trim());
  if (match) sums.set(match[2]!, match[1]!);
}

const archive = (platform: string): string => {
  const name = `t3-tui-${platform}.tar.gz`;
  const sha = sums.get(name);
  if (!sha) throw new Error(`missing checksum for ${name}`);
  return `url "https://github.com/ducan-ne/t3.tui/releases/download/v#{version}/${name}"\n      sha256 "${sha}"`;
};

process.stdout.write(`class T3Tui < Formula
  desc "Native terminal UI frontend for T3 Code"
  homepage "https://github.com/ducan-ne/t3.tui"
  version "${version}"
  license "MIT"

  on_macos do
    on_arm do
      ${archive("darwin-arm64")}
    end
    on_intel do
      ${archive("darwin-x64")}
    end
  end

  on_linux do
    # The Linux build links these dynamically (macOS builds link them statically).
    depends_on "brotli"
    depends_on "libuv"
    depends_on "openssl@3"
    depends_on "zstd"

    on_arm do
      ${archive("linux-arm64")}
    end
    on_intel do
      ${archive("linux-x64")}
    end
  end

  def install
    # The binary loads its native libraries from its own directory, so keep everything together
    # in libexec and expose a wrapper rather than a symlink.
    libexec.install Dir["*"]
    env = {}
    if OS.linux?
      env[:LD_LIBRARY_PATH] = %w[brotli libuv openssl@3 zstd].map { |name| Formula[name].opt_lib }.join(":")
    end
    (bin/"t3-tui").write_env_script libexec/"t3-tui", env
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/t3-tui --version")
  end
end
`);
