import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Logger,
  Param,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { PrismaService } from '../common/prisma/prisma.service';
import { Public } from '../common/decorators/public.decorator';
import { WalletService } from './wallet.service';
import { LaboratorioDePaseService } from './laboratorio-de-pase.service';

/** Tope de líneas que escribe una sola llamada a `v1/log`. */
const MAX_LINEAS_LOG_APPLE = 20;
/** Tope de caracteres por línea de `v1/log`. */
const MAX_LARGO_LINEA_LOG_APPLE = 1000;

/** Una entrada de `v1/log` en UNA línea y con tope de largo. */
function lineaDeLog(entrada: unknown): string {
  let texto: string;
  try {
    texto = typeof entrada === 'string' ? entrada : JSON.stringify(entrada) ?? String(entrada);
  } catch {
    texto = String(entrada);
  }
  // Sin controles ni saltos: una entrada no puede fingir ser otra línea del log.
  return texto.replace(/[\x00-\x1f\x7f]+/g, ' ').slice(0, MAX_LARGO_LINEA_LOG_APPLE);
}

/**
 * Endpoints que Apple Wallet llama desde el dispositivo del usuario.
 * Spec: https://developer.apple.com/library/archive/documentation/PassKit/Reference/PassKit_WebService/WebService.html
 */
@Controller('wallet/apple')
export class WalletController {
  private logger = new Logger(WalletController.name);

  constructor(
    private prisma: PrismaService,
    private wallet: WalletService,
    private laboratorio: LaboratorioDePaseService,
  ) {}

  // Registro de dispositivo
  @Public()
  @Post('v1/devices/:deviceLibId/registrations/:passTypeId/:serial')
  @HttpCode(201)
  async register(
    @Param('deviceLibId') deviceLibId: string,
    @Param('serial') serial: string,
    @Body() body: { pushToken: string },
    @Req() req: Request,
  ) {
    const auth = req.headers['authorization'] ?? '';
    const token = String(auth).replace(/^ApplePass /, '');
    this.logger.log(
      `Apple Wallet REGISTER request: serial=${serial} device=${deviceLibId.slice(0, 12)} pushToken=${(body?.pushToken || '').slice(0, 12)}…`,
    );
    if (!body?.pushToken || typeof body.pushToken !== 'string') {
      this.logger.warn(`REGISTER rejected: pushToken inválido para ${serial}`);
      throw new BadRequestException('pushToken requerido');
    }
    // Pases de PRUEBA del laboratorio: no están en `pass`, viven en el bucket.
    if (LaboratorioDePaseService.esSerialDeLaboratorio(serial)) {
      if (!(await this.laboratorio.registrar(serial, token, deviceLibId, body.pushToken))) {
        throw new UnauthorizedException('unauthorized');
      }
      return { ok: true };
    }
    const pass = await this.prisma.pass.findUnique({ where: { serialNumber: serial } });
    // Pase en ESPERA (Fase 2 de citas): todavía no es una `Pass`. Solo se mira
    // cuando la serie no está en `Pass`: las tarjetas no pagan consulta extra.
    if (!pass && (await this.registrarPaseEnEspera(serial, token, deviceLibId, body.pushToken))) {
      return { ok: true };
    }
    if (!pass) {
      this.logger.warn(`REGISTER rejected: pass serial ${serial} not found`);
      // Apple PassKit espera 401 (no 201 con body de error) — si devolvemos
      // 201, el dispositivo cree que el registro fue exitoso y deja de
      // reintentar.
      throw new UnauthorizedException('unauthorized');
    }
    if (pass.authToken !== token) {
      // Ni un carácter de los tokens: el `authToken` es la llave con la que
      // Apple pide el pase actualizado, y se escribían sus 8 primeros (y los
      // del recibido). Para diagnosticar basta saber si llegó y cuánto mide.
      this.logger.warn(
        `REGISTER rejected: authToken mismatch for ${serial} (recibido ${token ? `${token.length} caracteres` : 'vacío'})`,
      );
      throw new UnauthorizedException('unauthorized');
    }

    await this.prisma.walletDevice.upsert({
      where: { passId_deviceLibraryId: { passId: pass.id, deviceLibraryId: deviceLibId } },
      update: { pushToken: body.pushToken },
      create: {
        passId: pass.id,
        deviceLibraryId: deviceLibId,
        pushToken: body.pushToken,
        platform: 'APPLE',
      },
    });
    this.logger.log(`REGISTER OK: pass=${pass.id} device=${deviceLibId.slice(0, 12)}`);
    return { ok: true };
  }

  @Public()
  @Delete('v1/devices/:deviceLibId/registrations/:passTypeId/:serial')
  async unregister(
    @Param('deviceLibId') deviceLibId: string,
    @Param('serial') serial: string,
  ) {
    if (LaboratorioDePaseService.esSerialDeLaboratorio(serial)) {
      await this.laboratorio.darDeBaja(serial, deviceLibId).catch(() => null);
      return { ok: true };
    }
    const pass = await this.prisma.pass.findUnique({ where: { serialNumber: serial } });
    if (!pass) {
      await this.prisma.paseEnEsperaDispositivo
        .deleteMany({ where: { deviceLibraryId: deviceLibId, pase: { serialNumber: serial } } })
        .catch(() => null);
      return { ok: true };
    }
    await this.prisma.walletDevice.deleteMany({
      where: { passId: pass.id, deviceLibraryId: deviceLibId },
    });
    return { ok: true };
  }

  @Public()
  @Get('v1/devices/:deviceLibId/registrations/:passTypeId')
  async listUpdates(@Param('deviceLibId') deviceLibId: string) {
    const [devices, deLaboratorio, enEspera] = await Promise.all([
      this.prisma.walletDevice.findMany({
        where: { deviceLibraryId: deviceLibId },
        include: { pass: true },
      }),
      // Sin esto, el iPhone recibe el push de una prueba del laboratorio,
      // pregunta qué cambió, no la ve en la lista y no la vuelve a pedir.
      this.laboratorio.serialesDelDispositivo(deviceLibId),
      // Lo mismo con los pases en espera (citas): si no salen aquí, el iPhone
      // no pide la cita reagendada. Los activados ya están en `walletDevice`.
      this.prisma.paseEnEsperaDispositivo.findMany({
        where: { deviceLibraryId: deviceLibId, pase: { activadoEn: null } },
        select: { pase: { select: { serialNumber: true } } },
      }),
    ]);
    return {
      lastUpdated: new Date().toISOString(),
      serialNumbers: [
        ...devices.map((d) => d.pass.serialNumber),
        ...deLaboratorio,
        ...enEspera.map((d) => d.pase.serialNumber),
      ],
    };
  }

  @Public()
  @Post('v1/log')
  log(@Body() body: any) {
    // Apple Wallet manda errores aquí cuando algo falla en el iPhone
    // (cert inválido, webServiceURL mal, pass.json mal armado, etc.)
    //
    // Es PÚBLICO y escribía una línea por entrada, sin tope de entradas ni de
    // longitud, con los saltos de línea tal cual: cualquiera llenaba los logs
    // o colaba líneas que parecían de otro servicio. Apple manda unas pocas
    // líneas cortas; el resto se resume en una.
    const logs = body?.logs;
    if (Array.isArray(logs) && logs.length > 0) {
      for (const entry of logs.slice(0, MAX_LINEAS_LOG_APPLE)) {
        this.logger.warn(`Apple Wallet log: ${lineaDeLog(entry)}`);
      }
      if (logs.length > MAX_LINEAS_LOG_APPLE) {
        this.logger.warn(
          `Apple Wallet log: ${logs.length - MAX_LINEAS_LOG_APPLE} líneas más descartadas`,
        );
      }
    } else if (body) {
      this.logger.warn(`Apple Wallet log payload: ${lineaDeLog(body)}`);
    }
    return { ok: true };
  }

  /**
   * Apple Wallet llama esto para descargar el .pkpass actualizado cuando
   * recibe un push silencioso. Spec exige:
   * - Authorization: ApplePass <authToken>
   * - 200 con bytes del .pkpass + If-Modified-Since soportado
   * - 401 si auth falla, 304 si nada cambió
   */
  @Public()
  @Get('v1/passes/:passTypeId/:serial')
  async fetchUpdatedPass(
    @Param('serial') serial: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const auth = req.headers['authorization'] ?? '';
    const token = String(auth).replace(/^ApplePass /, '');
    if (LaboratorioDePaseService.esSerialDeLaboratorio(serial)) {
      await this.enviarPaseDeLaboratorio(serial, token, req, res);
      return;
    }
    const meta = await this.wallet.getPassMeta(serial, token);
    // Una línea por respuesta: sin esto, «deslizó y no se actualizó» no deja
    // rastro y no hay forma de saber si el iPhone llegó, con qué
    // If-Modified-Since, ni qué le contestamos (Konys, 2026-10-12).
    const ims = req.headers['if-modified-since'];
    if (!meta && (await this.enviarPaseEnEspera(serial, token, req, res))) return;
    if (!meta) {
      this.logger.warn(`FETCH ${serial}: 401 (token ${token ? `de ${token.length} caracteres` : 'vacío'})`);
      res.status(401).end();
      return;
    }

    // If-Modified-Since: si el cliente ya tiene esta versión, devolvemos 304
    if (ims) {
      const since = new Date(String(ims)).getTime();
      if (since >= meta.lastUpdated.getTime()) {
        this.logger.log(`FETCH ${serial}: 304 (tiene ${String(ims)}, última ${meta.lastUpdated.toUTCString()})`);
        res.status(304).end();
        return;
      }
    }

    const buf = await this.wallet.generateApplePass(meta.id);
    this.logger.log(`FETCH ${serial}: 200 ${buf.length}b (tenía ${ims ? String(ims) : 'nada'})`);
    res.set({
      'Content-Type': 'application/vnd.apple.pkpass',
      'Last-Modified': meta.lastUpdated.toUTCString(),
    });
    res.send(buf);
  }

  /**
   * Registro de un iPhone en un pase EN ESPERA (Fase 2 de citas). `false` si la
   * serie no es de un pase en espera vivo o la llave no casa: quien llama
   * responde el 401 de siempre.
   */
  private async registrarPaseEnEspera(
    serial: string,
    token: string,
    deviceLibId: string,
    pushToken: string,
  ): Promise<boolean> {
    const pase = await this.prisma.paseEnEspera.findUnique({ where: { serialNumber: serial } });
    if (!pase || pase.activadoEn || pase.authToken !== token) return false;
    await this.prisma.paseEnEsperaDispositivo.upsert({
      where: { paseId_deviceLibraryId: { paseId: pase.id, deviceLibraryId: deviceLibId } },
      update: { pushToken },
      create: { paseId: pase.id, deviceLibraryId: deviceLibId, pushToken },
    });
    if (!pase.walletInstalledAt) {
      await this.prisma.paseEnEspera
        .update({
          where: { id: pase.id },
          data: { walletPlatform: 'APPLE', walletInstalledAt: new Date() },
        })
        .catch(() => null);
    }
    this.logger.log(`REGISTER OK (pase en espera): ${pase.id} device=${deviceLibId.slice(0, 12)}`);
    return true;
  }

  /** Descarga de un pase EN ESPERA. `false` = no es uno (o la llave no casa). */
  private async enviarPaseEnEspera(
    serial: string,
    token: string,
    req: Request,
    res: Response,
  ): Promise<boolean> {
    const meta = await this.wallet.metaPaseEnEspera(serial, token);
    if (!meta) return false;
    // Last-Modified va en segundos: se compara a esa precisión o nunca daría 304.
    const segundos = Math.floor(meta.lastUpdated.getTime() / 1000) * 1000;
    const ims = req.headers['if-modified-since'];
    if (ims && new Date(String(ims)).getTime() >= segundos) {
      res.status(304).end();
      return true;
    }
    const buf = await this.wallet.generarPaseEnEspera(meta.id);
    this.logger.log(`FETCH ${serial}: 200 ${buf.length}b (pase en espera)`);
    res.set({
      'Content-Type': 'application/vnd.apple.pkpass',
      'Last-Modified': meta.lastUpdated.toUTCString(),
    });
    res.send(buf);
    return true;
  }

  private async enviarPaseDeLaboratorio(serial: string, token: string, req: Request, res: Response) {
    const pase = await this.laboratorio.paseActual(serial, token);
    if (!pase) {
      res.status(401).end();
      return;
    }
    // Last-Modified va en segundos: se compara a esa precisión o nunca daría 304.
    const segundos = Math.floor(pase.actualizado.getTime() / 1000) * 1000;
    const ims = req.headers['if-modified-since'];
    if (ims && new Date(String(ims)).getTime() >= segundos) {
      res.status(304).end();
      return;
    }
    this.logger.log(`FETCH ${serial}: 200 ${pase.buf.length}b (laboratorio)`);
    res.set({
      'Content-Type': 'application/vnd.apple.pkpass',
      'Last-Modified': pase.actualizado.toUTCString(),
    });
    res.send(pase.buf);
  }
}
