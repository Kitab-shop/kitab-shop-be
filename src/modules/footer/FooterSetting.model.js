import mongoose from "mongoose";

const FooterLinkSchema = new mongoose.Schema(
  {
    label: {
      type: String,
      required: true,
      trim: true,
    },
    to: {
      type: String,
      required: true,
      trim: true,
    },
    position: {
      type: Number,
      default: 0,
    },
    enabled: {
      type: Boolean,
      default: true,
    },
  },
  { _id: true },
);

const FooterSectionSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
    },
    position: {
      type: Number,
      default: 0,
    },
    enabled: {
      type: Boolean,
      default: true,
    },
    links: {
      type: [FooterLinkSchema],
      default: [],
    },
  },
  { _id: true },
);

const FooterTrustBadgeSchema = new mongoose.Schema(
  {
    label: {
      type: String,
      required: true,
      trim: true,
    },
    icon: {
      type: String,
      enum: ["shield", "truck", "return", "verified"],
      default: "shield",
    },
    position: {
      type: Number,
      default: 0,
    },
    enabled: {
      type: Boolean,
      default: true,
    },
  },
  { _id: true },
);

const FooterSettingSchema = new mongoose.Schema(
  {
    sections: {
      type: [FooterSectionSchema],
      default: [],
    },
    trustBadges: {
      type: [FooterTrustBadgeSchema],
      default: [],
    },
    // Only `email` and `publicLocation` are ever served publicly (see
    // footer.controller.js toPublicContact). The phone number is shown to
    // signed-in customers with an order; the street address and map link only
    // to admins and on the bill of supply (bill-number.service.js).
    contact: {
      publicLocation: {
        type: String,
        default: "New Delhi, India",
        trim: true,
      },
      phone: {
        type: String,
        default: "+91 98XXX XXXXX",
        trim: true,
      },
      email: {
        type: String,
        default: "support@rivermossbooks.com",
        trim: true,
      },
      address: {
        type: String,
        default: "Rivermoss Books\n143, 3rd Floor, Hari Nagar Ashram,\nNear Khatu Shyam Mandir,\nNew Delhi 110014",
        trim: true,
      },
      mapUrl: {
        type: String,
        default: "https://www.google.com/maps/search/?api=1&query=Hari+Nagar+Ashram+New+Delhi+110014",
        trim: true,
      },
    },
    newsletterEnabled: {
      type: Boolean,
      default: true,
    },
    lastEditedByAdminId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "UserAuthenticationModel",
    },
  },
  { timestamps: true },
);

export default mongoose.model("FooterSetting", FooterSettingSchema);
