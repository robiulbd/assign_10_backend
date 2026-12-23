import { Router } from "express";
import { requireAuth } from "../middleware/auth.js";
import { Notification, User } from "../models/index.js";
import { ApiError, asyncHandler, pickString, toPlain, toPublicUser } from "../utils/http.js";

const router = Router();

router.get(
  "/me",
  requireAuth,
  asyncHandler(async (req, res) => {
    res.json({ user: toPublicUser(req.user.raw) });
  })
);

router.patch(
  "/profile",
  requireAuth,
  asyncHandler(async (req, res) => {
    const updates = {};
    if (req.body.name !== undefined) {
      const name = pickString(req.body.name);
      if (name.length < 2) throw new ApiError(400, "Full name must be at least 2 characters.");
      updates.name = name;
    }
    if (req.body.phone !== undefined) {
      const phone = pickString(req.body.phone);
      if (phone && !/^[+\d][\d\s\-()]{6,19}$/.test(phone)) {
        throw new ApiError(400, "Please enter a valid phone number.");
      }
      updates.phone = phone;
    }
    if (req.body.image !== undefined) {
      const image = pickString(req.body.image);
      if (image && !/^(https?:\/\/|\/)/i.test(image)) throw new ApiError(400, "Invalid profile image URL.");
      updates.image = image;
    }
    if (!Object.keys(updates).length) throw new ApiError(400, "No profile fields to update.");

    const user = await User.findByIdAndUpdate(req.user.id, { $set: updates }, { returnDocument: "after" });
    if (!user) throw new ApiError(404, "Account not found.");
    res.json({ user: toPublicUser(user), message: "Profile updated successfully." });
  })
);

router.get(
  "/notifications",
  requireAuth,
  asyncHandler(async (req, res) => {
    const [notifications, unreadCount] = await Promise.all([
      Notification.find({ userId: req.user.id }).sort({ createdAt: -1 }).limit(30).lean(),
      Notification.countDocuments({ userId: req.user.id, read: false }),
    ]);
    res.json({ notifications: notifications.map(toPlain), unreadCount });
  })
);

router.patch(
  "/notifications/:id/read",
  requireAuth,
  asyncHandler(async (req, res) => {
    const notification = await Notification.findOneAndUpdate(
      { _id: req.params.id, userId: req.user.id },
      { $set: { read: true } },
      { returnDocument: "after" }
    ).lean();
    if (!notification) throw new ApiError(404, "Notification not found.");
    res.json({ notification: toPlain(notification) });
  })
);

router.post(
  "/notifications/read-all",
  requireAuth,
  asyncHandler(async (req, res) => {
    await Notification.updateMany({ userId: req.user.id, read: false }, { $set: { read: true } });
    res.json({ message: "All notifications marked as read." });
  })
);

export default router;
