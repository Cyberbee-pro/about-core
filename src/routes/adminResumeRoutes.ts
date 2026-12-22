import { Router } from "express";
import {
  uploadAdminResume,
  deleteAdminResume,
} from "../controllers/connectController";
import { authMiddleware } from "../middlewares/authMiddleware";
import {
  resumeUploadFields,
  processResumeUpload,
} from "../middlewares/uploadMiddleware";

const router = Router();

router.use(authMiddleware);

router.post(
  "/",
  resumeUploadFields,
  processResumeUpload,
  uploadAdminResume
);
router.delete("/", deleteAdminResume);

export default router;
