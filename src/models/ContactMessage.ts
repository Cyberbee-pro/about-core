import { Schema, model, Document } from "mongoose";
import { isValidEmail } from "../utils/stringUtils";

export interface IContactMessage extends Document {
  name: string;
  email: string;
  message: string;
  read: boolean;
  createdAt: Date;
}

const ContactMessageSchema = new Schema<IContactMessage>(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
    },
    email: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      maxlength: 180,
      validate: {
        validator: (val: string) => isValidEmail(val),
        message: "email must be a valid email address",
      },
    },
    message: {
      type: String,
      required: true,
      trim: true,
      maxlength: 4000,
    },
    read: {
      type: Boolean,
      default: false,
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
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

ContactMessageSchema.index({ createdAt: -1 });
ContactMessageSchema.index({ read: 1, createdAt: -1 });

export const ContactMessage = model<IContactMessage>(
  "ContactMessage",
  ContactMessageSchema
);
