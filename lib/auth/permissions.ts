export const permissionLabels = {
  "products.register": "Registrere produkter",
  "products.cost.read": "Se innkjøpspris",
  "products.cost.write": "Endre innkjøpspris ved produktregistrering",
} as const;

export type Permission = keyof typeof permissionLabels;
export const permissionKeys = Object.keys(permissionLabels) as Permission[];

export function isPermission(value: unknown): value is Permission {
  return typeof value === "string" && Object.hasOwn(permissionLabels, value);
}

export function registrationPermissions(permissions: readonly Permission[]) {
  const costRead = permissions.includes("products.cost.read");
  return {
    register: permissions.includes("products.register"),
    costRead,
    costWrite: costRead && permissions.includes("products.cost.write"),
  };
}
