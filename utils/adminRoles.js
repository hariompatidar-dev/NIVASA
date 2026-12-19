const mongoose = require("mongoose");
const User = require("../models/user.js");
const AdminRoleGuard = require("../models/adminRoleGuard.js");
const ExpressError = require("./ExpressError.js");

const ROLE_GUARD_ID = "serialized-user-role-changes";

async function ensureRoleGuardExists(roleGuardModel = AdminRoleGuard) {
  try {
    await roleGuardModel.updateOne(
      { _id: ROLE_GUARD_ID },
      { $setOnInsert: { revision: 0 } },
      { upsert: true },
    );
  } catch (error) {
    // Concurrent first use may race to create the singleton document.
    if (error.code !== 11000) throw error;
  }
}

async function setUserRole(
  userId,
  role,
  { userModel = User, adminRoleGuardModel = AdminRoleGuard } = {},
) {
  if (!mongoose.isValidObjectId(userId)) throw new ExpressError(400, "Choose a valid user.");
  if (role !== "user" && role !== "admin") throw new ExpressError(400, "Choose a valid user role.");

  await ensureRoleGuardExists(adminRoleGuardModel);
  const session = await userModel.db.startSession();
  let changedUser;

  try {
    await session.withTransaction(async () => {
      // Every role mutation writes the same document. Transactions that overlap
      // therefore conflict and retry against the latest administrator count.
      await adminRoleGuardModel.updateOne(
        { _id: ROLE_GUARD_ID },
        { $inc: { revision: 1 } },
        { session },
      );

      const user = await userModel.findById(userId).session(session);
      if (!user) throw new ExpressError(404, "User not found.");

      if (user.role === "admin" && role === "user") {
        const adminCount = await userModel.countDocuments({ role: "admin" }).session(session);
        if (adminCount <= 1) {
          throw new ExpressError(400, "At least one administrator must remain.");
        }
      }

      user.role = role;
      await user.save({ session });
      changedUser = user;
    });
  } finally {
    await session.endSession();
  }

  return changedUser;
}

module.exports = { setUserRole };
