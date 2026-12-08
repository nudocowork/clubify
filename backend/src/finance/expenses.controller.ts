import { Body, Controller, Delete, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { SoloPlataformaGuard } from '../common/guards/solo-plataforma.guard';
import { IsBoolean, IsNumber, IsOptional, IsString, Matches } from 'class-validator';
import { CurrentUser, AuthUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { ExpenseService } from './expense.service';
import { rangoDe } from './where-periodo';

class CreateExpenseBody {
  @IsString() concept!: string;
  @IsOptional() @IsString() categoryId?: string;
  @IsOptional() @IsString() supplier?: string;
  @IsOptional() @IsNumber() amountUsd?: number;
  @IsOptional() @IsNumber() pctRate?: number;
  @IsOptional() @IsNumber() pctBase?: number;
  @IsOptional() @IsString() currency?: string;
  @IsOptional() @IsString() method?: string;
  @IsOptional() @IsString() account?: string;
  @IsOptional() @IsString() status?: 'PENDING' | 'REVIEW' | 'PARTIAL' | 'PAID';
  @IsOptional() @IsString() receiptUrl?: string;
  @IsOptional() @IsString() note?: string;
  /**
   * OBLIGATORIA. Antes era opcional y el servicio caía a la fecha del
   * sistema: un egreso creado desde mayo terminaba en septiembre.
   */
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'Falta la fecha del egreso: ponla en formato AAAA-MM-DD.',
  })
  expenseDate!: string;
  /** El período que se está gestionando ("2026-05"), para contrastar. */
  @IsOptional() @IsString() periodo?: string;
  /** Guardar aunque la fecha sea de otro período. */
  @IsOptional() @IsBoolean() confirmarOtroPeriodo?: boolean;
}
class PayExpenseBody {
  @IsNumber() amountPaidUsd!: number;
  @IsOptional() @IsString() method?: string;
  @IsOptional() @IsString() account?: string;
  @IsOptional() @IsString() receiptUrl?: string;
}
class StatusBody {
  @IsString() status!: 'PENDING' | 'REVIEW' | 'PARTIAL' | 'PAID';
}
class CategoryBody {
  @IsString() name!: string;
  @IsOptional() @IsString() color?: string;
}
class CategoryActiveBody {
  @IsBoolean() active!: boolean;
}
class MontoDesdeBody {
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'El mes va en formato AAAA-MM.' })
  desde!: string;
  @IsNumber() montoUsd!: number;
}

class BajaDesdeBody {
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'El mes va en formato AAAA-MM.' })
  desde!: string;
}
class RecurringBody {
  @IsString() concept!: string;
  @IsOptional() @IsString() categoryId?: string;
  @IsOptional() @IsString() supplier?: string;
  @IsNumber() amountUsd!: number;
  @IsString() periodicity!: string;
  @IsOptional() @IsString() method?: string;
  @IsOptional() @IsString() account?: string;
  @IsOptional() @IsString() note?: string;
  /** Mes "YYYY-MM" desde el que cuenta (el que se estaba viendo). */
  @IsOptional() @Matches(/^\d{4}-(0[1-9]|1[0-2])$/) desde?: string;
}

/**
 * CONTABILIDAD — Fase 2. Egresos + categorías + gastos recurrentes.
 * Solo Clubify por defecto (whiteLabelId null); `scope=all` incluye marcas.
 */
@Roles('SUPER_ADMIN')
@UseGuards(SoloPlataformaGuard)
@Controller('admin/contabilidad')
export class ExpensesController {
  constructor(private expenses: ExpenseService) {}

  // ── Egresos ──
  @Get('egresos')
  list(@Query('scope') scope?: string, @Query('categoryId') categoryId?: string, @Query('status') status?: string, @Query('period') period?: string) {
    return this.expenses.list({ onlyClubify: scope !== 'all', categoryId, status, ...rangoDe(period) });
  }

  @Get('egresos/resumen')
  resumen(@Query('scope') scope?: string, @Query('from') from?: string, @Query('to') to?: string, @Query('period') period?: string) {
    return this.expenses.summary({
      onlyClubify: scope !== 'all',
      ...(period
        ? rangoDe(period)
        : { from: from ? new Date(from) : undefined, to: to ? new Date(to) : undefined }),
    });
  }

  @Post('egresos')
  create(@Body() body: CreateExpenseBody, @CurrentUser() user: AuthUser) {
    return this.expenses.create({ ...body, actorId: user?.id ?? null });
  }

  @Patch('egresos/:id/pago')
  pay(@Param('id') id: string, @Body() body: PayExpenseBody) {
    return this.expenses.registerPayment(id, body);
  }

  @Patch('egresos/:id/estado')
  estado(@Param('id') id: string, @Body() body: StatusBody) {
    return this.expenses.setStatus(id, body.status);
  }

  // ── Categorías ──
  @Get('categorias')
  categorias() {
    return this.expenses.listCategories();
  }

  @Post('categorias')
  crearCategoria(@Body() body: CategoryBody) {
    return this.expenses.createCategory(body.name, body.color ?? null);
  }

  @Patch('categorias/:id')
  categoriaActiva(@Param('id') id: string, @Body() body: CategoryActiveBody) {
    return this.expenses.setCategoryActive(id, body.active);
  }

  // ── Gastos recurrentes ──
  @Get('gastos-recurrentes')
  recurrentes(@Query('scope') scope?: string) {
    return this.expenses.listRecurring({ onlyClubify: scope !== 'all' });
  }

  @Post('gastos-recurrentes')
  crearRecurrente(@Body() body: RecurringBody) {
    return this.expenses.createRecurring(body);
  }

  @Patch('gastos-recurrentes/:id')
  recurrenteActivo(@Param('id') id: string, @Body() body: CategoryActiveBody) {
    return this.expenses.setRecurringActive(id, body.active);
  }

  // ── Gastos operativos por mes (cuentan en la cascada desde mayo de 2026) ──
  @Get('gastos-operativos')
  gastosOperativos(@Query('scope') scope?: string, @Query('hasta') hasta?: string) {
    return this.expenses.grillaGastosOperativos(scope !== 'all', hasta);
  }

  @Patch('gastos-operativos/:id/monto')
  cambiarMonto(@Param('id') id: string, @Body() body: MontoDesdeBody) {
    return this.expenses.cambiarMontoDesde(id, body.desde, body.montoUsd);
  }

  /** La vista de un solo mes: los gastos que cuentan en `mes`, cada uno con lo
   *  que cuesta ese mes (PDF 19). */
  @Get('gastos-operativos/mes/:mes')
  gastosDelMes(@Param('mes') mes: string, @Query('scope') scope?: string) {
    return this.expenses.gastosDelMes(scope !== 'all', mes);
  }

  /** Da de baja un gasto desde `desde` (ese mes en adelante no vuelve a salir). */
  @Post('gastos-operativos/:id/baja')
  darDeBaja(@Param('id') id: string, @Body() body: BajaDesdeBody) {
    return this.expenses.darDeBajaDesde(id, body.desde);
  }

  /** Deshace la baja de un gasto. */
  @Delete('gastos-operativos/:id/baja')
  reactivar(@Param('id') id: string) {
    return this.expenses.reactivarGastoOperativo(id);
  }
}
