# Etiquetas de balanza y consulta de precios

## El problema que resuelve

La balanza de la charcutería imprime una etiqueta con un código de barras que **cambia en cada pesada**, aunque el producto sea el mismo.
Si el sistema buscara ese código completo como código de producto, cada bolsa de carne parecería un producto distinto y ninguna se reconocería.
El sistema separa las dos cosas: **qué producto es** (siempre igual) y **cuánto se pesó o cuánto cuesta esa pesada** (cambia).

## Cómo está armada la etiqueta

Con las etiquetas fotografiadas (CARNE, COSTILLA, HUESO ROJO):

```
2 900003 01190 5     CARNE      precio 11,40 $/kg   cantidad 11,90 $
2 900005 01540 6     COSTILLA   precio  5,00 $/kg   cantidad 15,40 $
2 900006 00290 0     HUESO ROJO precio  3,30 $/kg   cantidad  2,90 $
│ └─────┘ └───┘ └ dígito de control (EAN-13)
│    │      └ valor de la pesada: 01190 = 11,90 $  (aquí es el monto a pagar, en centavos)
│    └ código del producto en la balanza (PLU)
└ prefijo 2: GS1 reserva los códigos que empiezan por 2 para peso variable
```

Las tres etiquetas se verificaron: el dígito de control coincide y el valor coincide con el «CANTIDAD» impreso.
Si el producto se vende con otro formato (por ejemplo el peso en gramos en lugar del monto), se cambia en **Parámetros › Balanza (etiquetas)**.

## Cómo se usa

1. **Lo más rápido:** en **Productos**, abre el producto (por ejemplo la chuleta) y pasa por el lector, en la casilla «Códigos de barras», **cualquier etiqueta que la balanza haya impreso para ese producto**. El sistema detecta que es una etiqueta de balanza y pregunta si guarda su código de producto como «Código de balanza (PLU)»; al aceptar, el PLU queda en su casilla y la etiqueta no se guarda como código de barras (cada pesada trae un código distinto, así que solo serviría para esa bolsa). Después se guarda el producto. Si el código es de un producto empacado que empieza por 2, se responde que no y queda como código normal.
   También se puede escribir el PLU a mano. En resumen, cada producto que se pesa lleva su **Código de balanza (PLU)**: los dígitos 2 a 7 de la etiqueta. Para CARNE es `900003`. La unidad de venta debe ser `kg` y el precio es el precio por kilo. Los ceros a la izquierda no importan y el PLU no se repite entre productos.
2. En el **punto de venta**, el lector lee la etiqueta como cualquier código. El sistema encuentra el producto por el PLU, **cobra exactamente el monto de la etiqueta** y descuenta del inventario los kilos que corresponden.
3. Un código de barras normal, aunque empiece por 2, tiene prioridad: si un producto está registrado con ese código exacto, se vende como un producto cualquiera.
4. En **Parámetros › Balanza (etiquetas)** hay una prueba: se escanea una etiqueta y muestra el prefijo, el producto, el valor y cuánto se vendería, sin hacer una venta.

Mensajes que puede dar el sistema: «el dígito de control no coincide» (lectura incompleta; se vuelve a escanear), «la etiqueta trae el producto 900003, que no está asignado a ningún producto» (falta cargar el PLU) y «el producto no tiene precio de venta».

### Una limitación que conviene conocer

Estas etiquetas traen el **monto** (11,90 $), no el peso. El monto de la balanza está redondeado a 10 centavos (1,040 kg × 11,40 = 11,86 $, y la etiqueta dice 11,90 $).
El sistema cobra lo que dice la etiqueta y calcula los kilos como monto ÷ precio por kilo (11,90 ÷ 11,40 = 1,0439 kg), así que el inventario puede diferir unos gramos de la pesada real.
Es un error pequeño y sin sesgo, pero si se quiere que el inventario en kilos sea exacto, hay que configurar la balanza para que imprima el **peso** en el código (por ejemplo `01040` = 1,040 kg) y cambiar en Parámetros «El valor de la etiqueta es: El peso» con 3 decimales.
Si cambia el precio por kilo en el sistema, las etiquetas ya impresas se siguen cobrando por el monto que traen.

## Consultar precio

- **Desde la caja**, sin abrir una venta: en el punto de venta con el botón **Precio (F3)**, o desde el menú **Consultar precio**. Se escanea un producto, una etiqueta de balanza o se escribe parte del nombre. Muestra el precio en dólares y bolívares, el precio al mayor si existe, lo que dice la etiqueta y la existencia. Cualquier usuario con sesión puede usarla.
- **Pantalla para los clientes** (monitor en el pasillo con un lector de códigos): `/precios/<código de la empresa>/`, por ejemplo `https://tuabasto.ejemplo.com.ve/precios/mi-abasto/`. No pide sesión. Muestra el precio en dólares y bolívares en letra grande, la tasa del día, la etiqueta de la balanza y si el producto está disponible, sin la existencia exacta ni el costo. Vuelve sola a la pantalla de espera a los 14 segundos. También se puede escribir el nombre. El enlace y una explicación están en el menú **Consultar precio**.
  - Debe quedar siempre a pantalla completa (F11 en Chrome o Edge, o el acceso directo con `--kiosk`).
  - El lector de códigos es el de teclado (el más común) y la pantalla mantiene el foco sola.
  - Como la tienda en línea, los precios son públicos; la consulta limita a 120 por minuto por dirección.

## Detalles técnicos

- `balanza.js`: lectura de etiquetas, búsqueda del producto y consulta de precios. Probado en `test/balanza.js` con los tres códigos reales.
- `GET /api/productos/barra/:codigo` (punto de venta) devuelve además `etiqueta` con `plu`, `cantidad` y `monto_usd` cuando el código es una etiqueta.
- `GET /api/precio?q=` (con sesión) y `GET /api/app/precio?q=` (pública, con `X-Empresa`).
- `GET /api/balanza/probar?codigo=` (permiso de parámetros) y el parámetro `balanza` en `/api/parametros`.
- La columna `plu` de `productos` tiene índice único; no se carga todavía desde la plantilla de Excel (se escribe en la ficha de cada producto).
