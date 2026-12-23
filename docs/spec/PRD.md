# PRD — Multi-tenant Campaign Commerce Platform
**Estado:** Ready for agent planning · **Fecha:** 2026-10-14 · **Producto:** TBD · **Primer tenant:** el primer cliente (un taller de motos) · **Idioma:** es-AR

## 1. Visión y problema
Construir una plataforma B2B multi-tenant, white-label, para comercio digital, campañas promocionales, registro verificable de participaciones, premios múltiples, pagos, conciliación, operaciones en tiempo real y publicación de evidencias. El primer tenant es un taller de motos, el primer cliente; evitar código específico de marca en el dominio. No confundir plataforma de comercio/promociones con un servicio de apuestas. **No habilitar participaciones pagas ni adjudicaciones hasta aprobación legal y del PSP para la modalidad concreta.**

## 2. Objetivos
- Publicar landing pública del primer cliente, catálogo y micrositio de campañas con layouts independientes.
- Comprar productos digitales/físicos sin crear cuenta; obtener confirmación y acceso seguro al material.
- Registrar identidad, consentimiento y comprobantes, sin exponer DNI en consultas públicas.
- Operar campañas con uno o varios premios, ganadores, suplentes, entregas y documentación.
- Administrar y conciliar pagos Mercado Pago por organización, sin mezcla de fondos.
- Proporcionar tablero operativo casi en tiempo real, reportes y auditoría reproducible.
- Reutilizar la misma plataforma en nuevas organizaciones con tema, dominio, contenidos y credenciales propios.

## 3. No objetivos MVP
- Constructor visual drag-and-drop; marketplace de extensiones; múltiples PSP en producción; WhatsApp saliente; facturación SaaS; motor logístico avanzado; automatizaciones de marketing; app móvil nativa; mecanismo de selección no autorizado; métricas de probabilidad no fundamentadas.

## 4. Personas y RBAC
- `platform_superadmin`: administra organizaciones, habilita módulos, integraciones, dominios, políticas y auditoría global; acceso privilegiado con MFA.
- `org_owner`: configura miembros, campañas, contenido y consulta finanzas de su organización; no puede ver secretos en texto plano.
- `org_admin`: campañas, productos, premios, contenidos, participantes, reportes.
- `finance_manager`: pagos, conciliación, reportes y anomalías; no puede alterar asignaciones.
- `campaign_operator`: operaciones de campaña, evidencias, entregas y atención.
- `auditor`: lectura de evidencias, reglas, cierres, conciliaciones y logs.
- `support_agent`: acceso mínimo a datos de atención, con enmascaramiento.
- `draw_host` («Conductor del sorteo», odd/tasks/draw-room.md T4): conduce el sorteo en vivo y nada más. Su único permiso es `draws.run`: lee la sala del sorteo (campaña, premios, cupones contados, hash del manifiesto, Quiniela de la ronda, ganadores con nombre enmascarado y, con su consentimiento, nombre público), carga la Quiniela, hace las tiradas en la app y busca cupones. No gestiona campañas, pedidos, catálogo, contenido, configuración, auditoría ni finanzas; no decide adjudicaciones, entregas, desiertos ni publica resultados. `org_owner`, `org_admin`, `campaign_operator` y `platform_superadmin` también tienen `draws.run`. Lo asigna el equipo de plataforma (consola o `pnpm admin:user add-member`).
- `buyer`: **sin login**; consulta puntual con DNI + OTP/código de comprobante.
RBAC evaluado en API, con autorización por recurso y organización; los permisos nunca se derivan únicamente de menús ocultos.

## 5. Requisitos funcionales (IDs estables)
### FR-ORG — Organizaciones y configuración
- FR-ORG-01 SysAdmin crea/suspende organizaciones y define slug, branding, idioma, zona horaria, moneda y módulos.
- FR-ORG-02 Cada organización tiene configuración aislada de Mercado Pago, Resend, Storage, dominio y tema; credenciales cifradas, versionadas, rotables, jamás expuestas al cliente.
- FR-ORG-03 Credenciales MP por tenant con modo sandbox/producción, verificación de conectividad y auditoría; configurar desde SysAdmin; soporte para futura conexión OAuth si aplica.
- FR-ORG-04 Aislamiento lógico por `organization_id` en todas las entidades de negocio; RLS y filtros explícitos; índices compuestos por tenant.
- FR-ORG-05 Tema multi-theme: design tokens (colores, tipografía, bordes, sombras, espaciados, densidad, iconografía), dark/light, overrides por organización y opcionalmente campaña; contraste WCAG AA y fallback seguro.
- FR-ORG-06 Dominios personalizados y mapeo hostname→tenant con validación, sin permitir spoofing de tenant desde el cliente.
### FR-CMS — Sitio público
- FR-CMS-01 Home de cada organización configurable; catálogo, campañas activas/pasadas, FAQ, legales, contacto y redes.
- FR-CMS-02 `/sorteos`, `/sorteos/[slug]`, `/sorteos/[slug]/transparencia`, `/consulta`, `/tienda`; navegación contextual distinta de home corporativa.
- FR-CMS-03 Hero con fotografía/video auténtico, countdown basado en servidor, CTA, estado, premios, fecha, requisitos y reglas.
- FR-CMS-04 CMS para imágenes, video URLs, banners, copy, SEO/OpenGraph, FAQs, legales, ganadores y evidencias de entrega.
- FR-CMS-05 Incrustar transmisión en vivo y replay de YouTube; publicar acta y evidencias sin afirmar verificación externa inexistente.
### FR-COM — Comercio
- FR-COM-01 Productos digitales (manual PDF, bundles) y físicos (calcomanías); variantes, precio, impuestos, moneda, stock opcional, vigencia y recursos.
- FR-COM-02 Carrito con upsells transparentes y opt-in explícito, sin casillas preseleccionadas; total recalculado en backend. El único límite por compra de un producto es el «Máximo por compra» de su variante (de 1 a 1000, en el panel), sin un tope fijo por línea; una compra nunca suma más chances que los cupones que quedan en la campaña (asignados y reservados por pedidos que todavía se pueden pagar): la cotización lo informa y el checkout la rechaza antes del pago diciendo cuántos quedan (odd/tasks/limits-and-correction.md S2, S3).
- FR-COM-03 Checkout guest: DNI/tipo, nombre, apellido, email, teléfono obligatorio (es el medio para avisar al ganador; las órdenes anteriores a 2026-11-10 pueden no tenerlo, owner-feedback-2026-11-10 S8), provincia (una de las 24 jurisdicciones) y ciudad en toda compra (el envío va a esa ciudad y provincia), datos fiscales/logísticos cuando apliquen; validación; los datos se conservan sin borrado (ADR 0010). Provincia y ciudad son datos personales: se guardan en el snapshot del comprador de la orden, los listados del panel muestran solo la provincia y la ciudad requiere permiso de PII.
- FR-COM-04 Crear orden pendiente, snapshot de precios y reglas; no confiar en importe del navegador.
- FR-COM-05 Entregar PDF con URL firmada y vencimiento, recibo y comprobante; reenvío controlado y rate limit.
- FR-COM-06 Consentimientos separados para transacción, privacidad y marketing (opt-in por canal); registrar versión y timestamp. Los ganadores se publican siempre con nombre, apellido y chances, sin consentimiento que pedir, y nunca con ciudad, documento, domicilio, email ni teléfono (owner-feedback-2026-11-14 S3, que reemplaza el consentimiento opcional `winner_publicity` de owner-feedback-2026-10-28 S5; las decisiones ya guardadas se conservan y no se consultan). La ciudad dejó de publicarse en todos los lugares públicos (sitio, sala del sorteo, buscador en vivo) por decisión del dueño (odd/tasks/direct-raffle-checkout.md S25, 2026-11-26): un admin la consulta en el panel y el equipo pide el domicilio a quien gana. Esas compras exigen también que el comprador declare ser mayor de 18 años (`adult_declaration`, sin marcar por defecto, registrada con la versión de los términos): sin la declaración el API rechaza el pedido con `adult_declaration_required` y no guarda nada; las compras sin chances no la piden (S11, owner-feedback-2026-10-28).
- FR-COM-07 Pago directo del sorteo desde `/enlaces` (ADR 0027, odd/tasks/direct-raffle-checkout.md): una opción del bloque `links` por organización, «Destino del link del sorteo», apagada por defecto (tienda). Con el pago directo, el botón del sorteo es un formulario POST que crea un pedido de una unidad del producto digital configurado, sin carrito, sin formulario de datos y sin consentimientos por pedido (decisión del dueño, S8), con el mismo control de compliance, cupones y reserva que el carrito, y lleva a Mercado Pago; la vuelta es la misma página de resultado. El comprador es quien pagó según Mercado Pago: su contacto se busca o crea por DNI/CUIT/CUIL del pagador, si no por su id de pagador de Mercado Pago, si no sin identificador (auditado). Sin email de Mercado Pago no se envía nada y el pedido lo registra («Sin email»). Cada pedido guarda su origen, `cart` («Carrito»), `direct_link` («Enlace directo») o, desde odd/tasks/checkout-insights.md S1, `raffle_picker` («Selección de chances») para la opción elegida en `/sorteo`, que se comporta como el enlace directo (comprador según Mercado Pago); los pedidos anteriores no cambian. Mientras el navegador va a Mercado Pago, la página muestra un cargador en los colores de la organización, con la animación que elige el mismo bloque («Animación al ir al pago»: «Simple» por defecto o «Motor»), y el botón no se puede enviar dos veces (odd/tasks/checkout-loader.md). La dirección corta `/sorteo` muestra la campaña que recibe participaciones con la misma acción que `/enlaces`; abrirla nunca crea un pedido (odd/tasks/sorteo-route.md S2). Con el pago directo, en `/sorteo` se eligen las chances: una opción por cada producto digital activo al que la regla bloqueada de esa campaña da chances, una unidad por compra; el navegador envía solo cuál, y la API la valida, le pone el precio del catálogo y reserva sus chances (S4-S6). Una tercera opción del mismo ajuste, «Elegir chances en /sorteo y pagar en Mercado Pago», deja el pago directo encendido y hace que el botón de `/enlaces` sea un link a `/sorteo`, donde se eligen las chances y se paga igual; se vuelve al pago directo o a la tienda con el mismo ajuste, sin deploy (odd/tasks/enlaces-via-sorteo.md S1). La tienda y su checkout (FR-COM-03, FR-COM-06) no cambian.
- FR-COM-08 Contexto de la compra (ADR 0028, odd/tasks/checkout-insights.md S2, S4): cada pedido nuevo (carrito, enlace directo, selección de chances) registra cómo llegó su comprador al pago: la página donde empezó (`/enlaces`, `/sorteo` o el checkout), el sitio de origen, el user agent y lo que se lee de él (app con navegador interno: Instagram, Facebook, Messenger, TikTok, WhatsApp u otra; navegador, tipo de dispositivo y sistema), la dirección IP del cliente y su ubicación aproximada (país, provincia, ciudad, leída sin conexión de DB-IP Lite), los segundos en la página antes de enviar y la vuelta de Mercado Pago (primera vez, último estado, cantidad). Registrarlo nunca frena ni hace fallar una compra. Solo lo ven los administradores de plataforma, colapsado en el detalle del pedido. La IP y la ciudad se borran a los 90 días. Las visitas siguen sin contarse (ADR 0019): el registro empieza con el pedido.
### FR-PAY — Pagos
- FR-PAY-01 Integrar Mercado Pago por tenant, Checkout Pro en MVP sujeto a aprobación; `external_reference` interna única.
- FR-PAY-02 Webhook autenticado + consulta server-to-server de pago, importe, moneda, merchant, estado y referencia.
- FR-PAY-03 Idempotencia por proveedor/payment ID, transición de estados y transacción atómica de confirmación y participaciones.
- FR-PAY-04 Gestionar pendientes, rechazados, reembolsos, chargebacks, errores y reintentos; definir impacto en elegibilidad según reglas publicadas.
- FR-PAY-05 Conciliación programada por operaciones, más conciliación de liquidaciones/saldos cuando API/reportes lo permitan; exportar CSV de sistema y PSP; mostrar diferencias, evidencia y resolución humana sin inventar aprobaciones.
- FR-PAY-06 Distinguir bruto, comisiones, reintegros, neto estimado, acreditado, disponible y salidas; no inferir saldo disponible de ventas aprobadas.
### FR-CAMP — Campañas y premios
- FR-CAMP-01 Crear borrador, revisión, publicación, apertura, cierre, adjudicación, entrega y archivo; transiciones validadas por API. La campaña se crea desde el panel ("Nueva campaña", `POST /admin/campaigns`, permiso `campaigns.manage`) siempre como borrador, sin demo ni apertura, con sus aprobaciones pendientes y la versión 1 de las bases en borrador; las fechas pueden quedar a definir en borrador y revisión y son obligatorias para publicar o abrir (`missing_schedule`) (S5, owner-feedback-2026-11-10).
- FR-CAMP-02 Fechas y horas con zona horaria, inicio/cierre, streaming, modalidad, autoridad/organismo aplicable, bases legales versionadas y reglas de elegibilidad.
- FR-CAMP-03 Configurar múltiples premios por campaña: vehículo, dinero, producto, digital; valor declarado, cantidad, orden, ganadores/suplentes, condiciones y evidencia.
- FR-CAMP-04 Separar `prizes`, `prize_awards`, `prize_fulfillments`; registrar aceptación, rechazo, sustitución permitida y entrega.
- FR-CAMP-05 Configurar ofertas/bundles y reglas de participación **solo para modalidades autorizadas**; no presuponer que comprar más genera más chances.
- FR-CAMP-06 Bloquear reglas esenciales al abrir campaña; cambios materiales requieren nueva versión, aprobación y comunicación.
### FR-ENTRY — Participaciones y transparencia
- FR-ENTRY-01 Identidad única por organización/tipo de documento/documento normalizado, con UUID interno; no usar DNI como PK. Una persona es su DNI de 8 dígitos (uno de 7 se completa con un cero adelante), aunque el documento llegue como CUIT o CUIL: un CUIT o CUIL de 11 dígitos con dígito verificador válido y prefijo 20, 23, 24 o 27 se guarda y se busca como el DNI de sus dígitos 3 a 10; el CUIT de una empresa (30, 33, 34) queda como CUIT. Vale en el checkout (la opción se llama «CUIT/CUIL»), en el pagador de Mercado Pago, en Consultar y en el buscador del panel; la migración 0039 llevó los identificadores existentes a esa regla, salvo los que chocaban con el DNI de otro contacto, que quedan como estaban y se cuentan en el log del despliegue (odd/tasks/buyer-identity-dni.md S1-S3).
- FR-ENTRY-02 Ledger append-only de participaciones, estado de elegibilidad y origen; restricciones de unicidad y concurrencia.
- FR-ENTRY-03 Consulta de DNI requiere OTP a contacto verificado o código de acceso robusto; no revelar existencia de DNI ni PII a terceros; rate limiting y anti-enumeración.
- FR-ENTRY-04 Mostrar comprobante, identificadores, cantidad y estado propios; probabilidades solo si el método autorizado permite cálculo exacto y con denominador correcto; advertir variación hasta cierre.
- FR-ENTRY-05 Portal público con totales agregados, reglas, cierre, hash SHA-256 del registro canónico, procedimiento, acta, transmisión, adjudicaciones y entregas con privacidad.
- FR-ENTRY-06 Mecanismo de selección parametrizable únicamente tras definición legal; si usa lotería oficial, registrar fuente oficial, extracción y algoritmo reproducible; si escribano, registrar acta y datos de intervención.
### FR-OPS — Operaciones y administración
- FR-OPS-01 Dashboard privado por tenant con ventas, participantes, entradas, pagos, premios comprometidos, premios pagados, comisiones de Mercado Pago informadas (y los pagos sin comisión informada), gastos, neto proyectado (ventas − reintegros − comisiones − premios − gastos) y alertas; se ve general (toda la organización) o por campaña, con la vista en la dirección. Cada campaña tiene sus gastos (categoría fija, detalle, monto, fecha; los carga el dueño o finanzas, con auditoría) y su balance, proyectado mientras vende y final desde que cierra (ADR 0025). Entre las alertas, en las dos vistas, cada campaña abierta que usó el 80% de sus cupones (asignados más reservados) avisa «Se usó el 80% de los cupones de <campaña>: quedan N.» (odd/tasks/limits-and-correction.md S4).
- FR-OPS-02 Actualización casi en tiempo real mediante Broadcast privado + snapshot/resync, sin prometer latencia fija de un segundo.
- FR-OPS-03 Lista de movimientos, filtros, exportaciones y reconciliación con autorización; PII minimizada y acciones auditadas.
- FR-OPS-04 Gestión de campañas, contenidos, premios, ganadores, links de video, fotos de entrega, legales, usuarios y roles. Cada link de video (link de seguimiento, ADR 0019) elige dónde llega: «Inicio» (`/?src=`, por defecto y para los links anteriores), «Enlaces» (`/enlaces?src=`) o «Sorteo» (`/sorteo?src=`); la visita y la atribución de la compra son las mismas en los tres (odd/tasks/sorteo-route.md S3).
- FR-OPS-05 Registro de auditoría de accesos sensibles, cambios de configuración, integraciones, reglas, conciliación y premios; retención y protección ante alteraciones.
- FR-OPS-06 Buscador de cupones en vivo para el stream del sorteo (`/admin/campanas/[id]/en-vivo`, permiso `campaigns.operate`): un pedido por búsqueda dice si el cupón no se vendió, está anulado, participa del sorteo (habilitado en el manifiesto publicado de la ronda) o tiene un premio; muestra nombre completo y chances obtenidas solo para un cupón con premio adjudicado (FR-COM-06, owner-feedback-2026-11-14 S3); nunca ciudad (odd/tasks/direct-raffle-checkout.md S25), documento, email, teléfono ni domicilio; lista de cupones buscados y modo presentación (S7, owner-feedback-2026-10-28).
- FR-OPS-07 Reenvío de la compra desde el detalle del pedido (`orders.resend`: dueño y soporte): corrige el email de ese pedido, después de confirmarlo por teléfono con quien compró, y vuelve a enviar el comprobante, las descargas y los cupones, o los reenvía al mismo email; solo compras pagadas, con confirmación, a lo sumo 5 reenvíos por pedido cada 24 horas y auditoría con los emails enmascarados (odd/tasks/checkout-two-steps.md S5). Una corrección cierra lo que recibió el email mal escrito: los enlaces de descarga de ese pedido emitidos antes y los códigos y sesiones de Consultar abiertos de ese email para esa persona (odd/tasks/limits-and-correction.md S1).
- FR-OPS-08 Herramientas del dueño en el pedido (`orders.manage`, solo el dueño): cargar a mano el nombre y el apellido del comprador desde el detalle (con `orders.pii`; el pedido lo marca "cargado a mano" y el contacto lo toma solo si su nombre era el de ese pedido) y eliminar, con confirmación, un pedido vencido del que no depende nada (sin pagos, cupones, diferencias de conciliación, enlaces de descarga ni sesiones de Consultar); los consentimientos firmados de un pedido vencido que nunca se pagó se eliminan con él (odd/tasks/hotfix-2026-11-28.md S1); uno que es registro dice por qué queda. Ambas acciones quedan en la auditoría sin datos personales (odd/tasks/order-buyer-data.md S3, S4).
- FR-OPS-09 Conversión por organización en la consola de plataforma (ADR 0028, odd/tasks/checkout-insights.md S3): solo los administradores de plataforma ven, para una organización y un período de días de su zona horaria («Desde» y «Hasta», ambos incluidos; por defecto los últimos 30 días; hasta 366 días), los pedidos creados, los que volvieron de Mercado Pago, los pagados (también los devueltos después), los abandonados (vencidos sin ningún pago en Mercado Pago), los que no se pagaron tras intentarlo, los que siguen esperando el pago y la conversión (pagados sobre creados); el tiempo hasta pagar (mediana y percentil 90, desde la creación del pedido hasta la aprobación del pago); y la misma cuenta por origen, por app o navegador, por dispositivo, por provincia, por hora del día y por página. Los pedidos sin contexto de la compra (anteriores a FR-COM-08) se cuentan en los totales y figuran como «Sin datos» en los desgloses. Son solo cantidades: nunca una dirección IP, una ciudad, un user agent ni datos del comprador. Las visitas siguen sin contarse (ADR 0019). Por campaña (odd/tasks/checkout-insights.md S6): se puede elegir una campaña de la organización o «Todas las campañas»; con una campaña se cuentan solo sus pedidos y, sin fechas, el período va del día de su apertura al de su cierre (como mucho hoy). Sin una campaña elegida se muestra la que toma participaciones o, si no hay, la más reciente. Hay rangos rápidos («Toda la campaña», «Hoy», «Últimos 7 días», «Últimos 30 días»), las fechas siguen editables y la dirección de la página guarda la campaña y las fechas para compartirla. El detalle de cada campaña enlaza a su conversión, solo para los administradores de plataforma.
### FR-NOTIF — Mensajería
- FR-NOTIF-01 Email transaccional de compra, disponibilidad, comprobante y consulta OTP mediante cola durable. El email de compra con chances adjunta, por cada campaña, un ticket PNG con el estilo de la organización (nombre, logo, colores y fuentes del tema), la campaña, el nombre de pila, el comprobante, los cupones, la fecha del sorteo si se conoce y el sitio, y lo muestra también en el cuerpo; nunca documento, email ni teléfono (owner-feedback-2026-11-10 S9, ADR 0023). Sin Apple/Google Wallet por ahora.
- FR-NOTIF-02 Abstracción `NotificationProvider` con plantillas, idioma, preferencias, consentimientos, intentos y estados.
- FR-NOTIF-03 **Futuro:** WhatsApp Business oficial, templates aprobados, recordatorios de fecha, enlace a vivo, anuncios de resultados, unsubscribe y costos.

## 6. Flujos críticos
**Compra:** carrito→API recalcula→orden PENDING→orden de Checkout Pro (API de Orders de MP) con la cuenta de la organización→webhook de la orden→validación de firma y consulta MP→transacción de confirmación→participaciones según modalidad autorizada→outbox→email→consulta privada.
**Compra directa (FR-COM-07):** botón del sorteo en `/enlaces` (POST)→API crea orden PENDING sin comprador de una unidad del producto configurado→orden de Checkout Pro sin `payer`→webhook→consulta MP del pago y su pagador→contacto por identidad del pagador→participaciones→outbox→email si hay→misma página de resultado.
**Conciliación:** job periódico→listar/consultar operaciones MP→match por payment ID, reference, importe, moneda y estado→anomalías→revisión humana→exportaciones y evidencia.
**Cierre:** bloquear nuevas participaciones→resolver pagos en tránsito según reglas→congelar lista elegible→generar manifest y hash→publicar compromiso→ejecutar mecanismo aprobado→guardar acta y resultados→verificar ganador→publicar resultado→registrar entrega.
**SysAdmin:** crear organización→configurar tema/dominio→asignar roles→cargar integración MP cifrada→probar sandbox→aprobar go-live→monitorear sin mezclar tenants.

## 7. Modelo de datos conceptual
`organizations`, `organization_domains`, `organization_themes`, `organization_integrations`, `organization_members`, `roles`, `role_permissions`, `campaigns`, `campaign_rule_versions`, `campaign_media`, `campaign_faqs`, `products`, `product_assets`, `offers`, `offer_items`, `contacts`, `contact_identifiers`, `contact_consents`, `orders`, `order_items`, `payments`, `payment_events`, `payment_settlements`, `reconciliation_runs`, `reconciliation_items`, `participation_entries`, `entry_allocations`, `entry_ledger_events`, `draw_events`, `draw_manifests`, `prizes`, `prize_awards`, `prize_fulfillments`, `notifications`, `notification_attempts`, `audit_events`, `outbox_events`.
Invariantes: dinero en enteros de unidad menor (centavos); timestamps UTC + zona horaria de presentación; claves UUID; FKs; restricciones únicas `(organization_id, provider, provider_payment_id)`; un webhook repetido no duplica entradas; una participación nunca se asigna a otro tenant; reversión nunca borra el historial.

## 8. Requisitos no funcionales
- Seguridad: OWASP ASVS L2 como referencia; TLS, CSP, CSRF donde aplique, protección SSRF en media URLs, rate limits, secrets server-only, MFA admin, logs sin secretos/PII, backups y recuperación ensayada.
- Privacidad: Ley argentina 25.326 y normativa aplicable; finalidad, minimización, derechos ARCO (la supresión bloquea el registro en lugar de destruirlo), conservación sin borrado de compras y evidencia del sorteo (ADR 0010), marketing solo con opt-in, cifrado, controles de acceso; no exponer DNI en endpoints públicos.
- Performance (objetivos, validar con pruebas): LCP móvil p75 <2.5 s, INP p75 <200 ms, CLS <0.1, API p95 <300 ms para lecturas locales sin terceros, reconciliación eventual con métricas y alertas.
- Fiabilidad: idempotencia de pagos, outbox transaccional, workers reintentables, DLQ o estado dead-letter, migraciones reversibles donde sea posible, monitoreo Sentry y alertas.
- Accesibilidad: WCAG 2.2 AA objetivo; responsive 360px+, teclado, reduced motion, contraste, textos legibles.
- Realtime: eventos privados, snapshot inicial, secuencia/versionado y resync tras reconexión.
- SEO: SSR, metadatos, OG images, sitemap, canonical, schema.org donde aplique.

## 9. Criterios de aceptación end-to-end
- AC-01 Comprador completa checkout sin cuenta, MP confirma por API y la orden se marca pagada exactamente una vez incluso con 10 webhooks duplicados.
- AC-02 Dos tenants con datos, credenciales y roles distintos no pueden consultar, mutar ni suscribirse a datos ajenos.
- AC-03 Una orden no se confirma por retorno del navegador ni por captura de transferencia.
- AC-04 El dashboard recibe eventos y se resincroniza correctamente tras pérdida de conexión.
- AC-05 SysAdmin configura MP para una organización sin revelar tokens al browser ni a otros tenants.
- AC-06 Una campaña tiene 1 vehículo, 10 premios monetarios y 5 físicos; adjudicaciones, suplencias y entregas independientes.
- AC-07 DNI ajeno no permite consultar participaciones sin segundo factor; endpoints resisten enumeración.
- AC-08 Las reglas publicadas no se reescriben silenciosamente tras apertura.
- AC-09 Conciliación detecta pago ausente, monto diferente, refund y discrepancia de liquidación.
- AC-10 Tema del primer cliente y tema de otro tenant cambian sin fork de frontend.
- AC-11 Se puede generar y volver a verificar el hash del manifest final de participaciones.
- AC-12 Una campaña no puede pasar a estado activo si faltan aprobaciones legales/PSP requeridas. Cada aprobación la registra una persona: con autoridad y número de expediente o caso, o con la constancia en papel que declara el titular de la organización (ADR 0015). La plataforma nunca inventa números ni aprobaciones.

## 10. Roadmap y dependencias
**Fase 0 — Descubrimiento y compliance:** validar jurisdicción, modalidad, bases, autoridad, escribano/lotería y permiso MP; especificar tratamiento de datos y política de reintegros. *Bloquea activación de participaciones.*
**Fase 1 — Plataforma base:** monorepo, Supabase, tenant/RBAC, SysAdmin, temas, CMS y landing del primer cliente.
**Fase 2 — Commerce:** catálogo, carrito, guest checkout, MP sandbox, webhooks, ledger, email, archivos.
**Fase 3 — Operación:** dashboard realtime, conciliación, premios múltiples, administración de campañas y transparencia.
**Fase 4 — Lanzamiento:** pruebas de carga, pentest proporcional, DR, QA E2E, conciliación con casos reales, revisión legal, producción.
**Futuro:** WhatsApp, dominios white-label avanzados, CRM, marketing, APIs públicas, SaaS billing, más PSP.

## 11. Referencias visuales
- `../assets/references-local/reference-lgcars.png` (local only, not committed): captura aportada por el cliente, **solo referencia funcional**, no copiar diseño, contenido ni branding.
- Mockup vectorial de landing premium motorsport del primer cliente: en su paquete privado (`clients/`), fuera de la copia pública.
- `../assets/operations-concept.svg`: mockup vectorial de dashboard en tiempo real.
- `../assets/checkout-concept.svg`: mockup vectorial de compra con agregados.
- `DESIGN.md`: tokens, jerarquía y pautas de interfaz.

## 12. Decisiones cerradas / abiertas
**Cerradas:** Railway web+API+worker; PostgreSQL, buckets y login propio del back office en Railway (ADR 0020, reemplaza a Supabase Cloud); SvelteKit SSR; Fastify; TypeScript; Drizzle; Mercado Pago por organización configurado por SysAdmin; checkout guest; email MVP; WhatsApp futuro; temas por tenant; RBAC; dashboard realtime; conciliación; premios múltiples; el primer cliente como primer tenant.
**Abierta (marca):** nombre público y nombre final de repo. Usar `campaign-platform` como placeholder neutro.
**Dependencias regulatorias obligatorias (no decisiones de branding):** modalidad legal, permisos, reglas de asignación/selección, autoridad competente, tratamiento fiscal, aceptación PSP. No inventar estos datos.
