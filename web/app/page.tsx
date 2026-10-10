'use client';

import { useDashboard } from '@/hooks/use-dashboard';
import { useCreateOrder } from '@/hooks/use-create-order';
import { useAiBriefing } from '@/hooks/use-ai-briefing';
import { useAiChat } from '@/hooks/use-ai-chat';
import { USE_MOCK } from '@/lib/env';
import { formatDuration, formatNumber } from '@/lib/format';
import { Card } from '@/components/Card';
import { ConnectionNotice } from '@/components/ConnectionNotice';
import { LastUpdated } from '@/components/LastUpdated';
import { OrderButton } from '@/components/OrderButton';
import { InventoryGrid } from '@/components/InventoryGrid';
import { DishesInProgress } from '@/components/DishesInProgress';
import { OrdersHistory } from '@/components/OrdersHistory';
import { PurchasesHistory } from '@/components/PurchasesHistory';
import { RecipesPanel } from '@/components/RecipesPanel';
import { AiBriefingCard } from '@/components/AiBriefingCard';
import { AiChatPanel } from '@/components/AiChatPanel';
import {
  IconBox,
  IconCart,
  IconChef,
  IconCheck,
  IconClock,
  IconInbox,
  IconPot,
  IconRecipe,
  IconSparkles,
} from '@/components/icons';

/**
 * Panel operativo del gerente (HU-03). Compone los cinco bloques obligatorios
 * (CRITERIO-3.1) más el pedido de platos (HU-01) y el asistente (HU-04).
 *
 * Esta página no contiene lógica de negocio ni llamadas HTTP: toma los datos
 * de los hooks y los reparte entre componentes de presentación.
 */
export default function DashboardPage() {
  const { data, isLoading, lastUpdated, isShowingStaleData } = useDashboard();
  const order = useCreateOrder();
  const briefing = useAiBriefing();
  const chat = useAiChat();

  const isFirstLoad = isLoading && !data;
  const stats = data?.stats;

  return (
    <main className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-semibold tracking-wide text-orange-600 uppercase">
            Jornada de almuerzo gratis
          </p>
          <h1 className="text-2xl font-bold text-slate-900 sm:text-3xl">
            Así va el restaurante ahora mismo
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-slate-600">
            Todo se actualiza solo cada dos segundos. No necesitas recargar la página ni hacer
            nada: la cocina pide, compra y entrega por su cuenta.
          </p>
        </div>
        <div className="flex flex-col items-start gap-1.5 sm:items-end">
          <LastUpdated at={lastUpdated} isStale={isShowingStaleData} />
          {USE_MOCK ? (
            <span className="rounded-full bg-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700">
              Modo demostración · datos de ejemplo
            </span>
          ) : null}
        </div>
      </header>

      <div className="mt-4">
        <ConnectionNotice isVisible={isShowingStaleData} />
      </div>

      <section aria-label="Resumen de la jornada" className="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile
          icon={<IconCheck className="h-5 w-5" />}
          label="Platos entregados"
          value={stats ? formatNumber(stats.totalDelivered) : '—'}
          tone="ok"
        />
        <StatTile
          icon={<IconPot className="h-5 w-5" />}
          label="En preparación"
          value={stats ? formatNumber(stats.totalInProgress) : '—'}
          tone="info"
        />
        <StatTile
          icon={<IconChef className="h-5 w-5" />}
          label="No se pudieron preparar"
          value={stats ? formatNumber(stats.totalFailed) : '—'}
          tone={stats && stats.totalFailed > 0 ? 'warn' : 'neutral'}
        />
        <StatTile
          icon={<IconClock className="h-5 w-5" />}
          label="Tiempo típico por plato"
          value={stats ? formatDuration(stats.p95DeliveryMs) : '—'}
          tone="neutral"
        />
      </section>

      <div className="mt-5 grid gap-5 lg:grid-cols-3">
        {/* Columna de acción y asistente */}
        <div className="flex flex-col gap-5 lg:col-span-1">
          <Card
            title="Pedir platos"
            description="Indica cuántos platos preparar y la cocina se encarga del resto."
            icon={<IconInbox className="h-5 w-5" />}
          >
            <OrderButton
              onSubmit={order.submit}
              isPending={order.isPending}
              errorMessage={order.errorMessage}
              lastOrder={order.lastOrder}
            />
          </Card>

          <Card
            title="Resumen del asistente"
            description="Qué está pasando y qué conviene hacer, en pocas palabras."
            icon={<IconSparkles className="h-5 w-5" />}
          >
            <AiBriefingCard
              briefing={briefing.briefing}
              isError={briefing.isError}
              isLoading={briefing.isLoading}
              isFetching={briefing.isFetching}
              onRefresh={briefing.refresh}
            />
          </Card>

          <Card
            title="Pregúntale al asistente"
            description="Responde con los datos reales del restaurante."
            icon={<IconSparkles className="h-5 w-5" />}
          >
            <AiChatPanel messages={chat.messages} onSend={chat.send} isPending={chat.isPending} />
          </Card>
        </div>

        {/* Los cinco bloques obligatorios de HU-03 */}
        <div className="flex flex-col gap-5 lg:col-span-2">
          <Card
            title="Inventario de la bodega"
            description="Unidades disponibles de cada ingrediente."
            icon={<IconBox className="h-5 w-5" />}
          >
            {isFirstLoad ? <BlockSkeleton rows={2} /> : <InventoryGrid items={data?.inventory ?? []} />}
          </Card>

          <Card
            title="Platos en preparación"
            description="Qué está haciendo la cocina en este momento."
            icon={<IconChef className="h-5 w-5" />}
          >
            {isFirstLoad ? (
              <BlockSkeleton rows={4} />
            ) : (
              <DishesInProgress dishes={data?.dishesInProgress ?? []} />
            )}
          </Card>

          <div className="grid gap-5 xl:grid-cols-2">
            <Card
              title="Historial de pedidos"
              description="Cada pedido y cuántos platos se han entregado."
              icon={<IconInbox className="h-5 w-5" />}
            >
              {isFirstLoad ? (
                <BlockSkeleton rows={3} />
              ) : (
                <OrdersHistory orders={data?.recentOrders ?? []} />
              )}
            </Card>

            <Card
              title="Compras en la plaza"
              description="Lo que el sistema salió a comprar cuando faltó algo."
              icon={<IconCart className="h-5 w-5" />}
            >
              {isFirstLoad ? (
                <BlockSkeleton rows={3} />
              ) : (
                <PurchasesHistory purchases={data?.recentPurchases ?? []} />
              )}
            </Card>
          </div>

          <Card
            title="Recetas del menú"
            description="Las seis recetas disponibles y lo que lleva cada una."
            icon={<IconRecipe className="h-5 w-5" />}
          >
            {isFirstLoad ? <BlockSkeleton rows={2} /> : <RecipesPanel recipes={data?.recipes ?? []} />}
          </Card>
        </div>
      </div>

      <footer className="mt-8 pb-4 text-center text-xs text-slate-400">
        El tablero se actualiza solo. Si pierde la conexión, verás la última información conocida
        y seguiremos reintentando por ti.
      </footer>
    </main>
  );
}

const TONE_STYLES = {
  ok: 'text-emerald-700 bg-emerald-50',
  info: 'text-sky-700 bg-sky-50',
  warn: 'text-amber-800 bg-amber-50',
  neutral: 'text-slate-600 bg-slate-100',
} as const;

function StatTile({
  icon,
  label,
  value,
  tone,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  tone: keyof typeof TONE_STYLES;
}) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
      <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${TONE_STYLES[tone]}`}>
        {icon}
      </span>
      <div className="min-w-0">
        <p className="truncate text-xs text-slate-500">{label}</p>
        <p className="text-lg font-bold text-slate-900 tabular-nums">{value}</p>
      </div>
    </div>
  );
}

function BlockSkeleton({ rows }: { rows: number }) {
  return (
    <div className="flex flex-col gap-2" aria-busy="true" aria-label="Cargando información">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="h-10 w-full animate-pulse rounded-lg bg-slate-100" />
      ))}
    </div>
  );
}
