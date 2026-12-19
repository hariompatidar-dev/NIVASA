const test = require("node:test");
const assert = require("node:assert/strict");
const { snapshotAuditState } = require("../test-support/mongoAuditSnapshot.js");

function createFakeDatabase(collections, { afterCatalogSnapshot } = {}) {
  const live = new Map(collections.map((collection) => [collection.name, collection]));
  const database = {
    listCollections() {
      return {
        async toArray() {
          const catalog = [...live.values()].map(({ name, type = "collection" }) => ({ name, type }));
          await afterCatalogSnapshot?.(live);
          return catalog;
        },
      };
    },
    collection(name) {
      return {
        listIndexes() {
          return {
            async toArray() {
              const entry = live.get(name);
              if (!entry) {
                const error = new Error(`Missing namespace ${name}`);
                error.codeName = "NamespaceNotFound";
                throw error;
              }
              return entry.indexes || [];
            },
          };
        },
        find() {
          return {
            sort() {
              return this;
            },
            async toArray() {
              const entry = live.get(name);
              if (!entry) throw new Error(`Missing namespace ${name}`);
              return entry.documents || [];
            },
          };
        },
      };
    },
  };
  return database;
}

const ownedCollections = [
  { name: "t_legacy_audit_0123456789abcdef", prefix: "t_legacy_audit" },
  { name: "t_legacy_users_0123456789abcdef", prefix: "t_legacy_users" },
];

test("audit snapshot supports empty existing and owned collections with indexes", async () => {
  const database = createFakeDatabase([
    { name: "NIVASA", indexes: [{ name: "_id_", key: { _id: 1 } }], documents: [] },
    { ...ownedCollections[0], indexes: [{ name: "_id_", key: { _id: 1 } }], documents: [] },
    { ...ownedCollections[1], indexes: [{ name: "_id_", key: { _id: 1 } }], documents: [] },
  ]);

  const snapshot = await snapshotAuditState(database, ownedCollections);

  assert.deepEqual(snapshot.collectionNames, [
    "NIVASA",
    "t_legacy_audit_0123456789abcdef",
    "t_legacy_users_0123456789abcdef",
  ]);
  assert.deepEqual(snapshot.documents, {
    NIVASA: [],
    "t_legacy_audit_0123456789abcdef": [],
    "t_legacy_users_0123456789abcdef": [],
  });
  assert.deepEqual(Object.keys(snapshot.indexes).sort(), snapshot.collectionNames);
});

test("audit snapshot ignores another generated collection removed after catalog listing", async () => {
  const otherTemporaryName = "t_cloudinary_cleanup_fedcba9876543210";
  const database = createFakeDatabase([
    { name: "NIVASA", indexes: [{ name: "_id_", key: { _id: 1 } }], documents: [{ _id: 1, keep: true }] },
    { ...ownedCollections[0], indexes: [{ name: "_id_", key: { _id: 1 } }], documents: [{ _id: 2 }] },
    { ...ownedCollections[1], indexes: [{ name: "_id_", key: { _id: 1 } }], documents: [{ _id: 3 }] },
    { name: otherTemporaryName, indexes: [{ name: "_id_", key: { _id: 1 } }], documents: [] },
  ], {
    afterCatalogSnapshot(live) {
      live.delete(otherTemporaryName);
    },
  });

  const snapshot = await snapshotAuditState(database, ownedCollections);

  assert.equal(snapshot.collectionNames.includes(otherTemporaryName), false);
  assert.equal(Object.hasOwn(snapshot.indexes, otherTemporaryName), false);
  assert.deepEqual(snapshot.indexes.NIVASA, [{ name: "_id_", key: { _id: 1 } }]);
  assert.deepEqual(snapshot.indexes[ownedCollections[0].name], [{ name: "_id_", key: { _id: 1 } }]);
  assert.deepEqual(snapshot.documents.NIVASA, [{ _id: 1, keep: true }]);
});
