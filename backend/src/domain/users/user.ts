/** Roles del sistema (§6.1). La tabla de permisos está en el README. */
export const USER_ROLES = ['PASSENGER', 'DRIVER', 'OPERATOR', 'ADMIN'] as const;
export type UserRole = (typeof USER_ROLES)[number];

export type UserStatus = 'ACTIVE' | 'BLOCKED';

export interface User {
  id: string;
  email: string;
  passwordHash: string;
  role: UserRole;
  name: string;
  phone: string | null;
  status: UserStatus;
  createdAt: Date;
}

/** Lo que se le muestra a un usuario sobre sí mismo: nunca el hash de la contraseña. */
export interface UserProfile {
  id: string;
  email: string;
  role: UserRole;
  name: string;
  phone: string | null;
  createdAt: string;
}

export function toProfile(user: User): UserProfile {
  return {
    id: user.id,
    email: user.email,
    role: user.role,
    name: user.name,
    phone: user.phone,
    createdAt: user.createdAt.toISOString()
  };
}
