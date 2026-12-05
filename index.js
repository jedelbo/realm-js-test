import Realm from "realm";

// 1. Define your data model
class Task extends Realm.Object {
  static schema = {
    name: "Task",
    primaryKey: "_id",
    properties: {
      _id: "objectId",
      name: "string",
      isComplete: { type: "bool", default: false },
    },
  };
}

async function runSyncApp() {
  // 2. Initialize the Atlas App Services client
  const app = new Realm.App({ id: "your-atlas-app-id", baseUrl: "edelbo.net" });

  // 3. Authenticate a user (e.g., Anonymous, Email/Password, or API Key)
  const credentials = Realm.Credentials.anonymous();
  const user = await app.logIn(credentials);
  console.log("Logged in with user ID:", user.id);

  // 4. Open a synced Realm using Flexible Sync
  const realm = await Realm.open({
    schema: [Task],
    sync: {
      user: user,
      flexible: true,
      // Subscribe to specific queries so Atlas knows what data to sync
      initialSubscriptions: {
        update(subs, realm) {
          subs.add(realm.objects(Task));
        },
      },
    },
  });

  // 5. Write data locally (automatically syncs in the background when connected)
  realm.write(() => {
    realm.create("Task", {
      _id: new Realm.BSON.ObjectId(),
      name: "Test legacy sync",
      isComplete: false,
    });
  });

  // Wait for local changes to upload (if connected to a live server)
  await realm.syncSession?.uploadAllLocalChanges();

  // 6. Clean up
  realm.close();
}

runSyncApp().catch(console.error);

