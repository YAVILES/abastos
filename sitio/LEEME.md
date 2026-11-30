# Sitio de presentación de Abasto Cloud

Página web estática (HTML, CSS y JavaScript sin dependencias de compilación) para publicar en un dominio propio.
Es independiente del sistema: no toca la base de datos ni el servidor de la app, y no hace falta reconstruir nada para actualizarla.

## Contenido

| Archivo | Qué es |
|---|---|
| `index.html` | Página principal: presentación, vitrina de abastos, capturas del sistema, preguntas frecuentes |
| `diagnostico.html` | Cuestionario de 14 preguntas. Al final arma un resumen y lo envía por WhatsApp o lo copia |
| `img/` | Capturas reales del sistema (empresa de ejemplo con datos ficticios) |

La única dependencia externa es Google Fonts (Nunito Sans y Poppins), cargada por `<link>`. Si se prefiere alojarlas, hay que descargarlas y cambiar ese `<link>`.

## Publicar

Basta con servir la carpeta `sitio/` como sitio estático. Ejemplo con Nginx (cambiar el dominio y la ruta):

```nginx
server {
    listen 80;
    server_name abastocloud.ejemplo.com.ve;
    root /opt/abastos/sitio;
    index index.html;
    location / { try_files $uri $uri/ =404; }
    location /img/ { expires 30d; add_header Cache-Control "public"; }
}
```

Después de activar el dominio, emitir el certificado (por ejemplo `certbot --nginx -d abastocloud.ejemplo.com.ve`).
Con `git pull` en el servidor, los cambios quedan publicados sin reiniciar nada. También sirve en GitHub Pages, Cloudflare Pages o Netlify apuntando a la carpeta `sitio`.

El sistema (la app) sigue en su propio dominio o subdominio, por ejemplo `tuabasto.ibartisoftware.com.ve`. Este sitio no debe reemplazar esa dirección.

## Cosas que se editan a mano

- **Número de WhatsApp**: constante `WA` al final de `index.html` y de `diagnostico.html` (código de país, sin signos). Si queda vacía, los botones de WhatsApp se ocultan.
- **Vitrina de abastos** (`index.html`, sección `id="abastos"`): cada abasto es una ficha `<a class="store">` con su nombre, sus etiquetas y el enlace a su página de pedidos (`/tienda/<codigo>/`). Para agregar uno se copia la ficha de «Inversiones Para Todos» y se cambia el nombre, las iniciales del círculo y el enlace. Los espacios «Aquí va tu abasto» son para los siguientes clientes; se borran cuando ya no hagan falta.
- **Antes de publicar la vitrina**: confirmar con cada abasto que está de acuerdo en aparecer, y que su catálogo ya esté cargado.
- **Capturas**: están en `img/`. Si cambia la interfaz del sistema conviene volver a tomarlas con datos de ejemplo, nunca con datos de un cliente.

## Lo que el sitio afirma del sistema

Los textos describen funciones que existen en el sistema: tasa del BCV automática, pago mixto, inventario sin existencias negativas, conteos cíclicos ABC, sugerencias de compra, Cashea, fiado, página de pedidos con QR, app de repartidor, reportes y análisis financiero.
También aclara lo que no hace: el ticket es un documento no fiscal y no sustituye la máquina fiscal; el sistema necesita internet; no se conecta todavía a balanzas.
Si se cambia alguna de esas funciones, hay que actualizar el texto.
