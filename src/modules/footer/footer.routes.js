import express from "express";
import {
  GetAdminFooterSettings,
  GetCustomerContact,
  GetFooterSettings,
  UpdateFooterSettings,
} from "./footer.controller.js";
import { TokenVerify } from "../../middleware/auth.middleware.js";
import { isAdmin } from "../../middleware/is-admin.middleware.js";
import { requirePermission } from "../../middleware/require-permission.middleware.js";
import { ADMIN_PERMISSIONS } from "../../config/admin-permissions.config.js";

const routes = express.Router();

// Public: support email and city only. The phone, street address and map link
// are never sent to an anonymous visitor.
routes.get("/settings", GetFooterSettings);
routes.get("/settings/admin", isAdmin, requirePermission(ADMIN_PERMISSIONS.THEME_MANAGE), GetAdminFooterSettings);
// The phone number, for signed-in customers with an order.
routes.get("/customer-contact", TokenVerify, GetCustomerContact);
routes.put("/settings", isAdmin, requirePermission(ADMIN_PERMISSIONS.THEME_MANAGE), UpdateFooterSettings);

export default routes;
