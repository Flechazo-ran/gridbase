import { hashPassword } from "./auth.crypto";

export const DEFAULT_ADMIN_USERNAME = "admin";
export const DEFAULT_ADMIN_PASSWORD = "admin";
export const DEFAULT_ADMIN_DISPLAY_NAME = "管理员";

type AdminBootstrapClient = {
  user: {
    findFirst(args: {
      where: { isAdmin: true; status: "active"; deletedAt: null };
      select: { id: true };
    }): Promise<{ id: string } | null>;
    create(args: {
      data: {
        username: string;
        displayName: string;
        passwordHash: string;
        isAdmin: true;
        status: "active";
        mustChangePassword: false;
      };
    }): Promise<unknown>;
  };
};

/** Creates the first administrator only; existing administrator state is authoritative. */
export async function bootstrapDefaultAdmin(
  prisma: AdminBootstrapClient,
): Promise<"created" | "unchanged"> {
  const existingAdmin = await prisma.user.findFirst({
    where: { isAdmin: true, status: "active", deletedAt: null },
    select: { id: true },
  });

  if (existingAdmin) {
    return "unchanged";
  }

  await prisma.user.create({
    data: {
      username: DEFAULT_ADMIN_USERNAME,
      displayName: DEFAULT_ADMIN_DISPLAY_NAME,
      passwordHash: await hashPassword(DEFAULT_ADMIN_PASSWORD),
      isAdmin: true,
      status: "active",
      mustChangePassword: false,
    },
  });

  return "created";
}
