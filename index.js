import { mkdirSync } from "node:fs";
import Realm from "realm";

mkdirSync("data", { recursive: true });

// A simple object model stored in a local Realm database file.
class Task extends Realm.Object {
  static schema = {
    name: "Task",
    primaryKey: "_id",
    properties: {
      _id: "objectId",
      description: "string",
      isComplete: { type: "bool", default: false },
      createdAt: "date",
    },
  };
}

const realm = await Realm.open({
  path: "data/tasks.realm",
  schema: [Task],
  schemaVersion: 1,
});

try {
  // Write: all changes must happen inside a write transaction.
  realm.write(() => {
    realm.create(Task, {
      _id: new Realm.BSON.ObjectId(),
      description: `Example task created at ${new Date().toISOString()}`,
      createdAt: new Date(),
    });
  });

  // Read and query.
  const tasks = realm.objects(Task).sorted("createdAt");
  const open = tasks.filtered("isComplete == false");
  console.log(`Total tasks: ${tasks.length}, open: ${open.length}`);

  // Update: mark the oldest open task complete.
  if (open.length > 1) {
    realm.write(() => {
      open[0].isComplete = true;
    });
  }

  for (const t of tasks) {
    console.log(`${t.isComplete ? "[x]" : "[ ]"} ${t.description}`);
  }
} finally {
  realm.close();
  // Lets Node.js exit: the SDK keeps the event loop alive until shut down.
  Realm.shutdown();
}
