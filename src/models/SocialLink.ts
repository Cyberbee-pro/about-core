import { Schema, model, Document } from "mongoose";
import { isValidSocialUrl } from "../utils/stringUtils";

export interface ISocialLink extends Document {
  label: string;
  url: string;
  platform: string;
  icon?: string;
  order: number;
  visible: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const SocialLinkSchema = new Schema<ISocialLink>(
  {
    label: {
      type: String,
      required: true,
      trim: true,
      maxlength: 80,
    },
    url: {
      type: String,
      required: true,
      trim: true,
      maxlength: 500,
      validate: {
        validator: (val: string) => isValidSocialUrl(val),
        message: "url must be a valid http, https, or mailto URL",
      },
    },
    platform: {
      type: String,
      required: true,
      trim: true,
      maxlength: 50,
    },
    icon: {
      type: String,
      trim: true,
      maxlength: 50,
    },
    order: {
      type: Number,
      required: true,
      default: 0,
      validate: {
        validator: (val: number) => Number.isInteger(val),
        message: "order must be an integer",
      },
    },
    visible: {
      type: Boolean,
      default: true,
    },
  },
  {
    timestamps: true,
    toJSON: {
      virtuals: true,
      versionKey: false,
      transform: (_doc, ret: Record<string, unknown>) => {
        ret.id = String(ret._id);
        return ret;
      },
    },
    toObject: {
      virtuals: true,
      versionKey: false,
      transform: (_doc, ret: Record<string, unknown>) => {
        ret.id = String(ret._id);
        return ret;
      },
    },
  }
);

SocialLinkSchema.index({ visible: 1, order: 1 });
SocialLinkSchema.index({ order: 1, createdAt: 1 });

export const SocialLink = model<ISocialLink>("SocialLink", SocialLinkSchema);
