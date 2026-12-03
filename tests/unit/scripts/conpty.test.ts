import { describe, expect, test } from "bun:test";
import { deflateRawSync } from "node:zlib";
import { unzipEntries } from "../../../scripts/conpty";

function zip(entries: readonly { name: string; data: Buffer; deflate: boolean }[]): Buffer {
  const locals: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const { name, data, deflate } of entries) {
    const body = deflate ? deflateRawSync(data) : data;
    const nameBytes = Buffer.from(name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(deflate ? 8 : 0, 8);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(deflate ? 8 : 0, 10);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, body);
    directory.push(central, nameBytes);
    offset += local.length + nameBytes.length + body.length;
  }
  const directoryBytes = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directoryBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directoryBytes, end]);
}

describe("unzipEntries", () => {
  const archive = zip([
    {
      name: "runtimes/win-x64/native/conpty.dll",
      data: Buffer.from("dll ".repeat(100)),
      deflate: true,
    },
    { name: "build/native/runtimes/x64/OpenConsole.exe", data: Buffer.from("exe"), deflate: false },
    { name: "inc/conpty.h", data: Buffer.from("header"), deflate: true },
  ]);

  test("reads stored and deflated entries by name", () => {
    const found = unzipEntries(archive, [
      "runtimes/win-x64/native/conpty.dll",
      "build/native/runtimes/x64/OpenConsole.exe",
    ]);
    expect(found.get("runtimes/win-x64/native/conpty.dll")?.toString()).toBe("dll ".repeat(100));
    expect(found.get("build/native/runtimes/x64/OpenConsole.exe")?.toString()).toBe("exe");
    expect(found.has("inc/conpty.h")).toBe(false);
  });

  test("names the entries the package lacks", () => {
    expect(() => unzipEntries(archive, ["runtimes/win-arm64/native/conpty.dll"])).toThrow(
      "runtimes/win-arm64/native/conpty.dll not in the package",
    );
  });
});
