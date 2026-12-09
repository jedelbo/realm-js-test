#!/usr/bin/env node
// realm-sync-client in JavaScript: log in at a token issuer, open a
// synchronized Realm and read or write a few notes in it.
//
//   node sync-client.js --issuer URL --app ID --user NAME
//                       [--add TEXT] [--watch]
//
// It logs in with Realm.App, which asks the issuer for the sync server's URL
// (GET /location) and keeps the access token fresh with the refresh token.
// The issuer lets the user in if they have been granted the app, and the
// client syncs the app's Realm.
// The login is kept in memory only, and the refresh token is revoked when
// the client exits. The user's copy of the Realm is kept in
// realm-sync/<app id>/<user>/default.realm below the current directory.
//
// The Realm has a single class, Note. Every run downloads the server's
// state, optionally adds a note, uploads it, and prints all notes. With
// --watch it keeps the session open and prints new notes as they arrive.
// It is the JavaScript counterpart of realm-sync-client in realm-core
// (src/realm/exec/realm_sync_client.cpp). See --help.

import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import Realm from "realm";

const usage = `Usage: node sync-client.js --issuer URL --app ID --user NAME [options]

Required:
  --issuer URL                  Token issuer, e.g. https://auth.example.com or http://127.0.0.1:8080.
                                It tells the client where the sync server is.
  --app ID                      App id. The client syncs the app's Realm, if the user has
                                been granted the app.
  --user NAME                   Username at the token issuer.

Actions (default: sync and list the notes):
  --add TEXT                    Add a note before listing.
  --watch                       Keep running and print new notes until interrupted.

Other:
  --password-stdin              Read the password from the first line of standard input.
                                Otherwise it is prompted for (without echo).
  --trust-certificate FILE      Trust this CA certificate (PEM) for https:// and wss://.
                                For wss:// it replaces the system trust store; for the
                                issuer's https:// it is added to it (NODE_EXTRA_CA_CERTS).
  --log-level LEVEL             Sync client log level: all, trace, debug, detail, info, warn,
                                error, fatal, off (default warn).
  --help                        Show this text.
`;

const logLevels = ["all", "trace", "debug", "detail", "info", "warn", "error", "fatal", "off"];

// Codes of the errors App reports when the issuer refuses a login.
const InvalidPassword = 4349;
const UserAppDomainMismatch = 4302;

class UsageError extends Error {}

class Note extends Realm.Object {
  static schema = {
    name: "Note",
    primaryKey: "_id",
    properties: {
      _id: "objectId",
      text: "string",
      author: "string",
      created: "date",
    },
  };
}

function parseCommandLine(argv) {
  const { values } = parseArgs({
    args: argv,
    strict: true,
    options: {
      help: { type: "boolean", short: "h" },
      issuer: { type: "string" },
      app: { type: "string" },
      user: { type: "string" },
      add: { type: "string" },
      watch: { type: "boolean" },
      "password-stdin": { type: "boolean" },
      "trust-certificate": { type: "string" },
      "log-level": { type: "string" },
    },
  });
  if (values.help) {
    return values;
  }
  for (const name of ["issuer", "app", "user"]) {
    if (values[name] === undefined) {
      throw new UsageError(`--${name} is required`);
    }
  }
  if (!/^https?:\/\//.test(values.issuer)) {
    throw new UsageError("--issuer must start with http:// or https://");
  }
  const logLevel = values["log-level"] ?? "warn";
  if (!logLevels.includes(logLevel)) {
    throw new UsageError("Invalid --log-level");
  }
  values["log-level"] = logLevel;
  return values;
}

// Reads one line from standard input. From a terminal, the typed characters
// are not echoed.
async function readPassword(fromStdin) {
  let line;
  if (fromStdin || !process.stdin.isTTY) {
    const rl = createInterface({ input: process.stdin, terminal: false });
    line = await new Promise((resolve) => {
      rl.once("line", resolve);
      rl.once("close", () => resolve(""));
    });
    rl.close();
  } else {
    process.stderr.write("Password: ");
    line = await new Promise((resolve, reject) => {
      const stdin = process.stdin;
      let input = "";
      const finish = (result, error) => {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.off("data", onData);
        process.stderr.write("\n");
        error ? reject(error) : resolve(result);
      };
      const onData = (chunk) => {
        for (const ch of chunk.toString("utf8")) {
          if (ch === "\r" || ch === "\n" || ch === "\u0004") {
            return finish(input);
          } else if (ch === "\u0003") {
            return finish(undefined, new UsageError("Interrupted"));
          } else if (ch === "\u007f" || ch === "\b") {
            input = input.slice(0, -1);
          } else {
            input += ch;
          }
        }
      };
      stdin.setRawMode(true);
      stdin.resume();
      stdin.on("data", onData);
    });
  }
  line = line.replace(/\r$/, "");
  if (!line) {
    throw new UsageError("No password given");
  }
  return line;
}

function formatTime(date) {
  const pad = (n) => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
}

function printNote(note) {
  console.log(`${formatTime(note.created)}  ${note.author}: ${note.text}`);
}

async function run(argv) {
  const args = parseCommandLine(argv);
  if (args.help) {
    process.stdout.write(usage);
    return 0;
  }
  const trustCertificate = args["trust-certificate"] && resolve(args["trust-certificate"]);
  if (trustCertificate && process.env.NODE_EXTRA_CA_CERTS !== trustCertificate) {
    // The App's HTTP requests use Node's fetch, which reads extra CA
    // certificates only at startup: run again with them.
    const child = spawnSync(process.execPath, process.argv.slice(1), {
      stdio: "inherit",
      env: { ...process.env, NODE_EXTRA_CA_CERTS: trustCertificate },
    });
    return child.status ?? 1;
  }
  const password = await readPassword(args["password-stdin"]);

  Realm.setLogLevel(args["log-level"]);

  // The login stays in memory. The App keeps its files, the users' Realms, in
  // realm-sync/ below the current directory.
  const app = new Realm.App({
    id: args.app,
    baseUrl: args.issuer,
    metadata: { mode: Realm.MetadataMode.InMemory },
  });
  const user = await logIn(app, args.user, password);
  console.error(`Logged in as '${user.id}'`);
  try {
    return await sync(args, user, trustCertificate);
  } finally {
    // Revokes the refresh token at the issuer.
    await user.logOut().catch((err) => console.error(`Logging out failed: ${errorMessage(err)}`));
  }
}

// The message of an error the SDK reports. Not every rejection is an Error:
// SyncSession's uploadAllLocalChanges() and downloadAllServerChanges() reject
// with Core's status, a plain { isOk, code, reason } object.
function errorMessage(err) {
  if (err instanceof Error) {
    return err.message;
  }
  if (typeof err?.reason === "string") {
    return err.reason;
  }
  return String(err);
}

async function logIn(app, username, password) {
  try {
    return await app.logIn(Realm.Credentials.usernamePassword(username, password));
  } catch (err) {
    if (err.code === InvalidPassword) {
      throw new Error("Login failed: wrong username or password");
    }
    if (err.code === UserAppDomainMismatch) {
      throw new Error("Login failed: the user has not been granted the app");
    }
    throw new Error(`Login failed: ${errorMessage(err)}`);
  }
}

async function sync(args, user, trustCertificate) {

  // Settles with the exit code: on a fatal sync error, or when interrupted
  // while watching.
  let stop;
  const stopped = new Promise((resolve) => (stop = resolve));

  // Downloads the server's current state before handing out the Realm.
  let realm;
  try {
    realm = await Realm.open({
      schema: [Note],
      schemaVersion: 1,
      sync: {
        user,
        ssl: trustCertificate ? { certificatePath: trustCertificate } : undefined,
        onError: (_session, error) => {
          console.error(`Sync error: ${error.message}${error.isFatal ? " (fatal)" : ""}`);
          if (error.isFatal) {
            stop(1);
          }
        },
      },
    });
  } catch (err) {
    console.error(`Opening the Realm failed: ${errorMessage(err)}`);
    return 1;
  }

  const notes = realm.objects(Note).sorted("created");
  try {
    if (args.add !== undefined) {
      realm.write(() => {
        realm.create(Note, {
          _id: new Realm.BSON.ObjectId(),
          text: args.add,
          author: user.id,
          created: new Date(),
        });
      });
      try {
        await Promise.race([realm.syncSession.uploadAllLocalChanges(), stopped]);
      } catch (err) {
        console.error(`Upload failed: ${errorMessage(err)}`);
        return 1;
      }
    }

    for (const note of notes) {
      printNote(note);
    }
    if (!args.watch) {
      return 0;
    }

    console.error("Watching for new notes; press Ctrl-C to stop.");
    notes.addListener((collection, changes) => {
      for (const i of changes.insertions) {
        printNote(collection[i]);
      }
    });
    for (const signal of ["SIGINT", "SIGTERM"]) {
      process.once(signal, () => stop(0));
    }
    return await stopped;
  } finally {
    notes.removeAllListeners();
    realm.close();
  }
}

let exitCode;
try {
  exitCode = await run(process.argv.slice(2));
} catch (err) {
  if (err instanceof UsageError || err.code?.startsWith?.("ERR_PARSE_ARGS")) {
    console.error(`Error: ${err.message}\n\n${usage}`);
    exitCode = 2;
  } else {
    console.error(`Error: ${errorMessage(err)}`);
    exitCode = 1;
  }
}
// Sync sessions keep native threads running; exit explicitly once done.
process.exit(exitCode);
