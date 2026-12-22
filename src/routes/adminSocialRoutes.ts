import { Router } from "express";
import {
  getAdminSocials,
  createSocial,
  updateSocial,
  deleteSocial,
} from "../controllers/connectController";
import { authMiddleware } from "../middlewares/authMiddleware";

const router = Router();

router.use(authMiddleware);

router.get("/", getAdminSocials);
router.post("/", createSocial);
router.patch("/:id", updateSocial);
router.delete("/:id", deleteSocial);

export default router;
