const {
  assertTestCollectionName,
  isTemporaryTestCollectionName,
} = require("../utils/mongoTestConfig.js");

async function snapshotAuditState(database, ownedCollections, preservedCollectionName = "NIVASA") {
  const ownedByName = new Map(
    ownedCollections.map((entry) => {
      assertTestCollectionName(entry.name, entry.prefix);
      return [entry.name, entry];
    }),
  );
  const collectionInfos = await database.listCollections({}, { nameOnly: false }).toArray();
  const stableInfos = collectionInfos.filter(
    (info) => !isTemporaryTestCollectionName(info.name) || ownedByName.has(info.name),
  );
  const stableInfoByName = new Map(stableInfos.map((info) => [info.name, info]));
  const preservedInfo = stableInfoByName.get(preservedCollectionName);

  if (preservedInfo?.type !== "collection") {
    throw new Error(`Expected the existing ${preservedCollectionName} collection to be present.`);
  }
  for (const name of ownedByName.keys()) {
    if (stableInfoByName.get(name)?.type !== "collection") {
      throw new Error(`Expected owned temporary collection ${name} to remain present during snapshot.`);
    }
  }

  const indexes = {};
  for (const info of stableInfos.filter(({ type }) => type === "collection")) {
    indexes[info.name] = await database.collection(info.name).listIndexes().toArray();
  }

  const documents = {
    [preservedCollectionName]: await database
      .collection(preservedCollectionName)
      .find({})
      .sort({ _id: 1 })
      .toArray(),
  };
  for (const name of ownedByName.keys()) {
    documents[name] = await database.collection(name).find({}).sort({ _id: 1 }).toArray();
  }

  return {
    collectionNames: stableInfos.map(({ name }) => name).sort(),
    indexes,
    documents,
  };
}

module.exports = { snapshotAuditState };
