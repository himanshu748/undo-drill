import { existsSync } from "node:fs";

// Fixture setup must use the system Git, never a command stub on the test PATH.
const binary = ["/usr/bin/git", "/usr/local/bin/git", "/opt/homebrew/bin/git"].find(existsSync);
if (!binary) throw new Error("Install Git in a standard system directory to run the fixtures");
export const systemGit = binary;
