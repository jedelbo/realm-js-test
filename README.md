# realm-js-test

`sync-client.js` is a small command-line client that syncs a Realm through a
self-hosted Realm sync server instead of Atlas App Services. It is the
JavaScript counterpart of `realm-sync-client` in the Realm Core fork.

Each run:

1. logs in at a token issuer (`realm-token-issuer`) with a username and password;
2. opens the app's Realm, downloading the server's current state from the sync
   server (`realm-sync-server`), whose address the token issuer provides;
3. adds a note if `--add` is given, uploads it, and prints all notes;
4. with `--watch`, keeps running and prints new notes as other clients add them;
5. logs out, which revokes the refresh token at the token issuer.

The Realm has a single class, `Note`, with a text, an author and a creation time.

## What you need

- Node.js 18 or later.
- The realm-js fork with self-hosted sync: <https://github.com/jedelbo/realm-js>,
  branch `je/realm-sync-server`, checked out next to this directory as
  `../realm-js`. The official realm-js cannot log in at the token issuer.
  `package.json` uses the fork directly
  (`"realm": "file:../realm-js/packages/realm"`).
- A checkout of the Realm Core fork with the sync server and the token issuer:
  <https://github.com/jedelbo/realm-core>, branch `je/realm-sync-server`.
  realm-js uses this fork as its submodule in
  `packages/realm/bindgen/vendor/realm-core`.
- The tools to build realm-js and Realm Core: CMake, Ninja, a C++ compiler and
  the OpenSSL development files, which the token issuer needs. See
  `../realm-js/contrib/building.md`.

The steps below assume this layout:

```
realm-js/
realm-js-test/    this directory
realm-core/       the fork, for the servers
```

## Build

### realm-js

Clone the fork and check out its `je/realm-sync-server` branch:

```sh
git clone -b je/realm-sync-server https://github.com/jedelbo/realm-js.git
```

This client was tested with commit `cb79cd07f` ("Sync with a self-hosted
realm-token-issuer and realm-sync-server"). If the branch has moved on and
something does not work, check out that commit:

```sh
cd realm-js
git checkout cb79cd07f
```

In an existing realm-js checkout, switch to the fork instead:

```sh
cd realm-js
git remote add jedelbo https://github.com/jedelbo/realm-js.git
git fetch jedelbo
git checkout -b je/realm-sync-server jedelbo/je/realm-sync-server
```

The fork's `.gitmodules` points the Core submodule at the Core fork, so run
`git submodule sync` after switching an existing checkout. `git submodule
update` then checks out the Core commit that realm-js is pinned to,
`a74785b3c` for `cb79cd07f`. `git submodule status` shows it.

Then build:

```sh
cd realm-js
git submodule sync --recursive
git submodule update --init --recursive
npm install --ignore-scripts
npm run build:ts --workspace realm
npm run build:node --workspace realm
```

Use `--ignore-scripts` when installing. Otherwise the install script of
the `realm` package downloads the official prebuilt `realm.node`, which has no
support for the self-hosted servers. `build:node` builds
`packages/realm/prebuilds/node/realm.node` from the Core submodule.

### The servers

```sh
git clone -b je/realm-sync-server https://github.com/jedelbo/realm-core.git
cd realm-core
git submodule update --init --recursive
cmake -B .build.debug -G Ninja -DCMAKE_BUILD_TYPE=Debug
cmake --build .build.debug --target RealmSyncServer RealmTokenIssuer
```

Build the servers from the same Core commit that realm-js uses, so the client
and the servers agree on the protocol. If the branch has moved on, run
`git checkout a74785b3c` (or whatever `git submodule status` shows in
realm-js) before building.

### This client

```sh
cd realm-js-test
npm install --ignore-scripts
```

This links `node_modules/realm` to `../realm-js/packages/realm`, so rebuilding
realm-js needs no new install here.

## Run

### Start the servers

`tools/run-sync-server.sh` in the Core checkout runs the token issuer and the
sync server together and manages users. Add a user for each person who will
sync. Each user gets access to an app id that the client will use, here
`notes`:

```sh
cd realm-core
tools/run-sync-server.sh add-user alice --app notes
tools/run-sync-server.sh add-user bob --app notes --access download
tools/run-sync-server.sh start
```

- `add-user` asks for the user's password, which must be at least 8
  characters.
- `--access download` makes bob read-only. Without it, a user can download and
  upload.
- `start` prints the addresses it listens on. By default the token issuer is at
  `http://127.0.0.1:8080` and the sync server at
  `ws://127.0.0.1:7800/realm-sync`.
- Everything is kept in `./sync-server-data`: the signing keys, `users.json` and
  the server's Realm files.
- Users and grants can be changed while the servers run.

See `tools/run-sync-server.sh --help` for ports, TLS, and access to single
Realms.

### Run the client

The client asks for the password:

```sh
cd realm-js-test
node sync-client.js --issuer http://127.0.0.1:8080 --app notes --user alice --add "Hello from alice"
```

```
Password:
Logged in as 'alice'
2026-12-09 18:06:50  alice: Hello from alice
```

Another user of the same app sees the note:

```sh
node sync-client.js --issuer http://127.0.0.1:8080 --app notes --user bob
```

To follow new notes as they arrive, until Ctrl-C:

```sh
node sync-client.js --issuer http://127.0.0.1:8080 --app notes --user bob --watch
```

`npm run sync -- <options>` runs the same command.

#### Options

| Option | |
|---|---|
| `--issuer URL` | Required. The token issuer, `http://` or `https://`. It tells the client where the sync server is. |
| `--app ID` | Required. The app id. The user must have been granted this app. |
| `--user NAME` | Required. The username at the token issuer. |
| `--add TEXT` | Add a note before listing the notes. |
| `--watch` | Keep running and print new notes until interrupted. |
| `--password-stdin` | Read the password from the first line of standard input, for scripts: `echo "$PW" \| node sync-client.js ... --password-stdin`. |
| `--trust-certificate FILE` | Trust this CA certificate (PEM), for servers started with `--tls-cert`. |
| `--log-level LEVEL` | Log level of the sync client: `all`, `trace`, `debug`, `detail`, `info`, `warn` (default), `error`, `fatal` or `off`. |
| `--help` | Show the usage. |

The exit status is:

- 0 on success;
- 1 if logging in, opening the Realm or syncing failed;
- 2 if the command line was wrong.

### Local files

Each user's copy of the Realm is
`realm-sync/<app id>/<username>/default.realm`. That path is relative to the
directory you run the client from, or to this directory with `npm run sync`.

- To give the same user a second device, run the client from another directory.
- To start a user over from the server's state, delete
  `realm-sync/<app id>/<username>`.
- The login is not saved, so every run logs in again.

The client always syncs the app's default Realm. On the server that Realm is
`/<app id>/default`, for example `/notes/default`.

## Errors

- **`Login failed: the user has not been granted the app`.** Grant the user the
  app:

  ```sh
  tools/run-sync-server.sh grant alice --app notes
  ```

- **`Login failed: wrong username or password`.** The username or the password
  is wrong.
- **`Upload failed: Permission denied (BIND)` after `--add`**, followed by
  `Sync error: Permission denied (BIND) (fatal)`. The user has no upload
  access, so the server refused the note. Core uses the same message for every
  refused request, not only for BIND. The note stays in the user's
  local file and is sent again on every later run, so delete
  `realm-sync/<app id>/<username>` to get rid of it.
- **Nothing syncs.** Run with `--log-level info` to see the sync client's
  connection attempts.
