import { Router } from "express";
import {
  getAdminMessages,
  updateAdminMessage,
  deleteAdminMessage,
} from "../controllers/connectController";
import { authMiddleware } from "../middlewares/authMiddleware";

const router = Router();

router.use(authMiddleware);

router.get("/", getAdminMessages);
router.patch("/:id", updateAdminMessage);
router.delete("/:id", deleteAdminMessage);

export default router;
