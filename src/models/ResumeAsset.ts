import { Schema, model, Document } from "mongoose";

export const RESUME_ASSET_SINGLETON_KEY = "default";

export interface IResumeAsset extends Document {
  singletonKey: string;
  resumeUrl: string | null;
  resumePublicId?: string | null;
  fileName: string;
  createdAt: Date;
  updatedAt: Date;
}

const ResumeAssetSchema = new Schema<IResumeAsset>(
  {
    singletonKey: {
      type: String,
      required: true,
      default: RESUME_ASSET_SINGLETON_KEY,
      unique: true,
    },
    resumeUrl: {
      type: String,
      default: null,
    },
    resumePublicId: {
      type: String,
      default: null,
    },
    fileName: {
      type: String,
      default: "resume.pdf",
      trim: true,
      maxlength: 200,
    },
  },
  { timestamps: true }
);

export const ResumeAsset = model<IResumeAsset>("ResumeAsset", ResumeAssetSchema);
