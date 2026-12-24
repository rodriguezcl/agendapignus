# Mis servicios en el celular

## Qué debe conseguir el técnico

Antes de viajar necesita identificar al cliente, entender la tarea, revisar materiales, zonas y planos y saber con quién va. Cuando está por salir necesita iniciar la visita, consultar la dirección y poder llamar. Al terminar necesita informar el resultado, registrar material utilizado y, si corresponde, dejar un seguimiento. La tarjeta anterior mostraba acciones de los tres momentos a la vez.

## Comparación del mismo servicio

Prueba en Edge con una cuenta técnica ficticia, un servicio de alarma, un segundo trabajo pendiente y sin material ni archivos adjuntos. Se contaron botones, enlaces y desplegables visibles en la primera tarjeta, incluidos los deshabilitados. No se incluyeron los controles de la barra superior ni el contenido de paneles cerrados. El ancho de referencia fue de 390 píxeles CSS.

| Momento | Controles antes | Controles ahora | Alto anterior | Alto actual |
| --- | ---: | ---: | ---: | ---: |
| Antes de salir | 12 | 5 | 1.278 px | 609 px |
| Visita iniciada | 12 | 8 | 1.226 px | 763 px |

El alto de la tarjeta pendiente bajó un 52 %. Esto mide espacio en pantalla. El ahorro de tiempo en campo todavía requiere observación con técnicos. Un servicio combinado, un reclamo asociado, fotos, un texto largo o permisos distintos pueden cambiar la cantidad y el alto.

## Qué se cambió

| Momento | Decisión y motivo |
| --- | --- |
| Próximo trabajo | Queda abierto. Los siguientes muestran su identificación y un solo botón para ver el detalle. Se evita repetir todos los controles en cada tarjeta. |
| Preparación | Se conservan detalle, equipo, materiales, zonas y planos cuando corresponden. En la prueba se ven Iniciar servicio, Zonas del abonado, Nueva solicitud, Fotos y archivos adjuntos y Otras acciones. |
| Salida | Iniciar servicio está arriba. Una pulsación registra el inicio en horario. Si se adelanta una visita de hoy, se pide confirmar el adelanto con el horario original. Se respetan los permisos y las restricciones de orden y fecha. |
| Viaje | Al confirmarse el inicio quedan juntos dirección, teléfono, Cómo llegar y Llamar. El mapa se despliega a demanda. El traslado con cambio de domicilio incluye las dos direcciones. |
| Trabajo en equipo | El inicio pertenece a la visita y vale para el equipo. A los compañeros se les habilita al actualizarse su agenda. Se evita pedir un inicio por cada integrante. |
| Cierre | Marcar completado o Registrar avance aparece cuando hay inicio. El horario de inicio queda como texto. Se mantiene la confirmación del informe por sus consecuencias sobre materiales, reclamos y agenda. |
| Excepciones | Otras acciones reúne historial, reprogramación y cancelación según permisos. No hace falta declarar una salida para avisar que no se pudo realizar la visita. Los controles vehiculares mantienen su flujo propio. |
| Conectividad | Sin conexión se deshabilita el inicio. Si el servidor lo rechaza, se muestra el error con el contacto oculto. Una lectura iniciada antes de la confirmación no revierte la tarjeta recién iniciada. |

## Revisión del resto del perfil móvil

Estas recomendaciones surgen de la revisión del código y del recorrido simulado. No se cambiaron los flujos independientes de estos módulos.

| Área | Evaluación | Recomendación |
| --- | --- | --- |
| Barra superior y navegación | Menú, avisos, actualizar y cerrar sesión compiten con el nombre del usuario, que se corta en pantallas estrechas. | En una segunda prueba mover Cerrar sesión al menú, manteniendo la confirmación y la advertencia de adjuntos pendientes. Conservar Actualizar en la barra por las conexiones inestables. |
| Tickets | Nueva solicitud antes de iniciar y Solicitar acción o seguimiento al cerrar pueden parecer equivalentes. | Diferenciar solicitud nueva de seguimiento del reclamo existente. Antes de quitar un acceso, medir cuántas solicitudes se crean en cada momento. |
| Fotos e informe | El acceso desde la tarjeta permite capturar evidencia durante el trabajo. El del informe permite revisarla al terminar. Ambos comparten el borrador. | Conservar ambos accesos y verificar en campo si se entiende qué fotos ya se guardaron y cuáles se enviarán con el informe. |
| Zonas y CCTV | Son consultas útiles antes de salir. Los planos también dependen de la disponibilidad de archivos y permisos. | Mantener accesos contextuales. Evitar obligar al técnico a entrar al módulo completo para consultar un plano. |
| Stock y devoluciones | La consulta de custodia y la preparación de una devolución tienen objetivos diferentes. | Conservar los dos destinos y la rendición desde el informe. Evitar sumar otro botón de stock a cada tarjeta. |
| Historial, presupuestos, flota y ayuda | Son destinos secundarios con permisos propios. La documentación del vehículo y el control semanal tienen distintas condiciones. | Mantenerlos en el menú. Conservar la acción directa para completar el control cuando corresponda. |

## Verificación y límites

Se simularon anchos de 320, 390 y 430 píxeles. En los tres casos los controles visibles de la tarjeta midieron al menos 44 píxeles de alto y no hubo desplazamiento horizontal. Se probó expandir el siguiente servicio, perder y recuperar conexión, rechazar y reintentar el inicio, abrir el mapa, desplegar otras acciones, abrir el informe y confirmar una salida anticipada. Las llamadas, mapas y respuestas del servidor se simularon. No se enviaron datos reales.

Se protegen los datos estructurados de contacto. Una dirección escrita manualmente en una observación, mensaje, imagen o plano podría seguir siendo visible. Conviene cargar direcciones y teléfonos solo en los campos destinados a esos datos.

El inicio registra el momento declarado de salida. Un intervalo entre inicio y cierre puede incluir viaje y espera. Para evaluar el cambio, comparar a futuro la frecuencia de inicios inmediatamente anteriores al cierre, distinguiendo controles, cancelaciones, visitas breves y jornadas. Antes de añadir otra marcación, observar si los técnicos encuentran cómo iniciar, llamar, reprogramar y finalizar sin ayuda.
