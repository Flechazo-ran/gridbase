import {
  bootstrapDefaultAdmin,
  DEFAULT_ADMIN_PASSWORD,
  DEFAULT_ADMIN_USERNAME,
} from "./admin-bootstrap";
import { verifyPassword } from "./auth.crypto";

describe("default administrator bootstrap", () => {
  function client(users: Array<{ id: string; isAdmin: boolean; deletedAt: Date | null }>) {
    return {
      user: {
        findFirst: jest.fn(async () => {
          const admin = users.find((user) => user.isAdmin && user.deletedAt === null);
          return admin ? { id: admin.id } : null;
        }),
        create: jest.fn(async ({ data }: { data: { username: string; displayName: string; passwordHash: string; isAdmin: true; status: "active"; mustChangePassword: false } }) => {
          users.push({ id: "created-admin", isAdmin: data.isAdmin, deletedAt: null });
          expect(data.username).toBe(DEFAULT_ADMIN_USERNAME);
          expect(data.status).toBe("active");
          expect(data.mustChangePassword).toBe(false);
          expect(data.passwordHash).not.toBe(DEFAULT_ADMIN_PASSWORD);
          await expect(verifyPassword(data.passwordHash, DEFAULT_ADMIN_PASSWORD)).resolves.toBe(true);
        }),
      },
    };
  }

  it("creates admin/admin only when no administrator exists", async () => {
    const users: Array<{ id: string; isAdmin: boolean; deletedAt: Date | null }> = [];
    const prisma = client(users);

    await expect(bootstrapDefaultAdmin(prisma)).resolves.toBe("created");
    await expect(bootstrapDefaultAdmin(prisma)).resolves.toBe("unchanged");
    expect(prisma.user.create).toHaveBeenCalledTimes(1);
  });

  it("does not create admin when another administrator already exists", async () => {
    const prisma = client([{ id: "existing", isAdmin: true, deletedAt: null }]);

    await expect(bootstrapDefaultAdmin(prisma)).resolves.toBe("unchanged");
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  it("creates admin when only ordinary users exist", async () => {
    const users = [{ id: "ordinary", isAdmin: false, deletedAt: null }];
    const prisma = client(users);

    await expect(bootstrapDefaultAdmin(prisma)).resolves.toBe("created");
    expect(prisma.user.create).toHaveBeenCalledTimes(1);
  });
});
