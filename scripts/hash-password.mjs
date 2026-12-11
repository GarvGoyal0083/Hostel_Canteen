// Generates a scrypt hash for ADMIN_*_PASSWORD_HASH env vars.
// Usage: node scripts/hash-password.mjs
// (prompts for the password so it never lands in shell history)
import crypto from "crypto";
import readline from "readline";

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
rl.question("Password to hash: ", (password) => {
  rl.close();
  if (!password) {
    console.error("No password entered.");
    process.exit(1);
  }
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  console.log(`\nscrypt$${salt.toString("hex")}$${hash.toString("hex")}`);
});
