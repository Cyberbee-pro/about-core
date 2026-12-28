import { Schema, model, Document } from "mongoose";
import { isValidHttpUrl, isValidSocialUrl, isValidSubaddress } from "../utils/stringUtils";

export interface ISocialLink extends Document {
  label: string;
  url: string;
  subaddress?: string;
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
        validator: function (this: { platform?: string; getUpdate?: unknown }, val: string) {
          if (this && typeof this.getUpdate === "function") {
            return isValidSocialUrl(val);
          }
          if (typeof this.platform === "string" && this.platform.trim().toLowerCase() === "email") {
            return /^mailto:/i.test(val) && isValidSocialUrl(val);
          }
          return isValidHttpUrl(val);
        },
        message: "url must be a valid http or https URL (or canonical mailto: URL for email platform)",
      },
    },
    subaddress: {
      type: String,
      trim: true,
      default: "",
      maxlength: 64,
      validate: {
        validator: (val: string) => val === "" || isValidSubaddress(val),
        message:
          "subaddress must be 1-64 characters containing only letters, digits, '.', '_', or '-'",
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
