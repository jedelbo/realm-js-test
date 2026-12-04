#!/usr/bin/env node
// realm-sync-client in JavaScript: log in at a token issuer, open a
// synchronized Realm and read or write a few notes in it.
//
//   node sync-client.js --issuer URL --user NAME --server URL --path /realm
//                       --file LOCAL.realm [--add TEXT] [--watch]
//
// The Realm has a single class, Note. Every run downloads the server's
// state, optionally adds a note, uploads it, and prints all notes. With
// --watch it keeps the session open and prints new notes as they arrive.
// It is the JavaScript counterpart of realm-sync-client in realm-core
// (src/realm/exec/realm_sync_client.cpp). See --help.

import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import Realm from "realm";

const usage = `Usage: node sync-client.js --issuer URL --user NAME --server URL --path PATH --file FILE [options]

Required:
  --issuer URL                  Token issuer, e.g. https://auth.example.com or http://127.0.0.1:8080.
  --user NAME                   Username at the token issuer.
  --server URL                  Sync server, e.g. wss://sync.example.com or ws://127.0.0.1:7800.
  --path PATH                   Realm path on the server, e.g. /alice/notes.
  --file FILE                   Local Realm file (created if missing).

Actions (default: sync and list the notes):
  --add TEXT                    Add a note before listing.
  --watch                       Keep running and print new notes until interrupted.

Other:
  --password-stdin              Read the password from the first line of standard input.
                                Otherwise it is prompted for (without echo).
  --trust-certificate FILE      Trust this CA certificate (PEM) for https:// and wss://
                                instead of the system trust store.
  --log-level LEVEL             Sync client log level: all, trace, debug, detail, info, warn,
                                error, fatal, off (default warn).
  --help                        Show this text.
`;

const logLevels = ["all", "trace", "debug", "detail", "info", "warn", "error", "fatal", "off"];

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
      user: { type: "string" },
      server: { type: "string" },
      path: { type: "string" },
      file: { type: "string" },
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
  for (const name of ["issuer", "user", "server", "path", "file"]) {
    if (values[name] === undefined) {
      throw new UsageError(`--${name} is required`);
    }
  }
  if (!/^wss?:\/\//.test(values.server)) {
    throw new UsageError("--server must start with ws:// or wss://");
  }
  if (!values.path.startsWith("/")) {
    throw new UsageError("--path must start with /");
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
  const trustCertificate = args["trust-certificate"];
  const password = await readPassword(args["password-stdin"]);

  Realm.setLogLevel(args["log-level"]);

  const user = await Realm.TokenUser.logIn({
    issuerUrl: args.issuer,
    serverUrl: args.server,
    username: args.user,
    password,
    ssl: trustCertificate ? { certificatePath: trustCertificate } : undefined,
  });
  console.error(`Logged in as '${user.id}'`);

  // Settles with the exit code: on a fatal sync error, or when interrupted
  // while watching.
  let stop;
  const stopped = new Promise((resolve) => (stop = resolve));

  // Downloads the server's current state before handing out the Realm.
  let realm;
  try {
    realm = await Realm.open({
      path: args.file,
      schema: [Note],
      schemaVersion: 1,
      sync: {
        user,
        partitionValue: args.path,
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
    console.error(`Opening the Realm failed: ${err.message}`);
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
        console.error(`Upload failed: ${err.message}`);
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
    console.error(`Error: ${err.message}`);
    exitCode = 1;
  }
}
// Sync sessions keep native threads running; exit explicitly once done.
process.exit(exitCode);
