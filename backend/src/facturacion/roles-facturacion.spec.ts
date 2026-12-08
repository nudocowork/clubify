import { beforeEach, describe, expect, it } from 'vitest';
import { FacturacionService } from './facturacion.service';
import { rolEfectivo } from './roles-facturacion';

describe('rol efectivo en Facturación', () => {
  it('el dueño siempre es gerente, tenga o no fila', () => {
    expect(rolEfectivo('TENANT_OWNER', null)).toBe('gerente');
    expect(rolEfectivo('TENANT_OWNER', 'mesero')).toBe('gerente');
  });
  it('sin fila = sin acceso', () => {
    expect(rolEfectivo('TENANT_STAFF', undefined)).toBeNull();
  });
  it('un valor raro en la base cuenta como sin acceso', () => {
    expect(rolEfectivo('TENANT_STAFF', 'cajero-jefe')).toBeNull();
  });
  it('el rol asignado vale', () => {
    expect(rolEfectivo('TENANT_CUSTOM', 'administrador')).toBe('administrador');
  });
});

// Base falsa mínima: negocio A activado (CO) con dueño y un mesero; negocio B aparte.
function crear() {
  const usuarios = [
    { id: 'dueno', tenantId: 'A', role: 'TENANT_OWNER' },
    { id: 'ana', tenantId: 'A', role: 'TENANT_STAFF' },
    { id: 'beto', tenantId: 'B', role: 'TENANT_STAFF' },
  ];
  const filas = new Map<string, { tenantId: string; userId: string; rol: string }>();
  const activados = new Set(['A', 'B']);
  const prisma = {
    tenant: { findUnique: async () => ({ country: 'CO' }) },
    posNegocio: { findUnique: async ({ where }: any) => ({ activo: activados.has(where.tenantId) }) },
    user: {
      findMany: async ({ where }: any) => usuarios.filter((u) => u.tenantId === where.tenantId),
      findUnique: async ({ where }: any) => usuarios.find((u) => u.id === where.id) ?? null,
    },
    posUsuario: {
      findMany: async ({ where }: any) => [...filas.values()].filter((f) => f.tenantId === where.tenantId),
      upsert: async ({ create }: any) => filas.set(`${create.tenantId}:${create.userId}`, create),
      deleteMany: async ({ where }: any) => filas.delete(`${where.tenantId}:${where.userId}`),
    },
  };
  return { svc: new FacturacionService(prisma as any), activados };
}

describe('Equipo → rol de Facturación', () => {
  let svc: FacturacionService;
  let activados: Set<string>;
  beforeEach(() => {
    ({ svc, activados } = crear());
  });

  it('lista al equipo: el dueño gerente fijo, los demás sin acceso', async () => {
    const r = await svc.equipo('A');
    expect(r.disponible).toBe(true);
    expect(r.miembros).toEqual([
      { userId: 'dueno', rol: 'gerente', fijo: true },
      { userId: 'ana', rol: null, fijo: false },
    ]);
  });

  it('asignar y quitar un rol', async () => {
    await svc.asignarRol('A', 'ana', 'mesero');
    expect((await svc.equipo('A')).miembros.find((m) => m.userId === 'ana')?.rol).toBe('mesero');
    await svc.asignarRol('A', 'ana', null);
    expect((await svc.equipo('A')).miembros.find((m) => m.userId === 'ana')?.rol).toBeNull();
  });

  it('no se le puede cambiar el rol al dueño', async () => {
    await expect(svc.asignarRol('A', 'dueno', 'mesero')).rejects.toThrow(/siempre es gerente/);
  });

  it('no se le asigna rol a alguien de otro negocio', async () => {
    await expect(svc.asignarRol('A', 'beto', 'mesero')).rejects.toThrow(/no es de tu equipo/);
  });

  it('rol inventado se rechaza', async () => {
    await expect(svc.asignarRol('A', 'ana', 'superjefe')).rejects.toThrow(/Rol inválido/);
  });

  it('sin Facturación activada no hay apartado ni se asigna', async () => {
    activados.delete('A');
    expect(await svc.equipo('A')).toEqual({ disponible: false, miembros: [] });
    await expect(svc.asignarRol('A', 'ana', 'mesero')).rejects.toThrow(/no está activa/);
  });
});
