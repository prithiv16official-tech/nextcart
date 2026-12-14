import { db } from "../src/config/db";
if (
  process.env.NODE_ENV === "production" ||
  !["localhost", "127.0.0.1"].includes(
    new URL(process.env.DATABASE_URL!).hostname,
  )
)
  throw Error("Local development only");
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-");
const cats = [
  "Microcontrollers",
  "Development Boards",
  "Sensors and Modules",
  "Electronic Components",
  "IoT Devices",
  "Robotics",
  "Soldering Tools",
  "Computer Accessories",
  "Cables and Connectors",
  "Power Supplies",
];
const products =
  "Arduino Uno R3|Arduino|0|699|ATmega328P · 5 V · 16 MHz\nESP32 Development Board|Espressif|1|449|Wi-Fi · BLE · 3.3 V\nRaspberry Pi Pico|Raspberry Pi|0|399|RP2040 · 133 MHz · USB\nHC-SR04 Ultrasonic Sensor|MakerLab|2|99|5 V · trigger and echo · 2–400 cm\nMPU6050 Accelerometer|MakerLab|2|189|I²C · six axes\nNEO-6M GPS Module|MakerLab|2|599|UART · ceramic antenna\nMAX30102 Heart Rate Sensor|MakerLab|2|249|I²C · dual LED · prototype use only\nSSD1306 OLED Display|MakerLab|2|199|128 × 64 · I²C · 0.96 inch\nDigital Multimeter|Voltworks|6|549|LCD · DC and AC ranges\nTemperature-Controlled Soldering Iron|Voltworks|6|799|60 W · adjustable dial\nBreadboard|Proto|3|129|830 tie points · 2.54 mm pitch\nJumper Wires|Proto|8|89|40 leads · 20 cm\nRelay Module|Proto|3|89|Single channel · 5 V coil\nUSB Type-C Cable|LinkLab|8|299|USB-A to USB-C · 1 m\nDC-DC Buck Converter|Voltworks|9|149|LM2596 · adjustable output\nNodeMCU ESP8266|Espressif|4|329|2.4 GHz Wi-Fi · micro USB\nPico W|Raspberry Pi|4|599|RP2040 · wireless LAN\nMotor Driver Module|Proto|5|219|L298N · two channels\nServo Controller|Proto|5|369|PCA9685 · 16 channels\nUSB-C Hub|LinkLab|7|1299|USB 3.0 · four ports\nUSB Ethernet Adapter|LinkLab|7|999|Gigabit Ethernet · USB-A\nArduino Nano|Arduino|0|499|ATmega328P · mini USB\nArduino Mega 2560|Arduino|1|1499|54 digital pins · 16 MHz\nESP32-C3 Mini|Espressif|1|379|RISC-V · Wi-Fi · BLE\nInfrared Sensor|MakerLab|2|79|Digital output · 3.3–5 V\nUSB Power Module|Voltworks|9|129|3.3 V and 5 V rails\nLogic Level Converter|Proto|3|69|Four channels · bidirectional\nMicro USB Cable|LinkLab|8|129|USB 2.0 · 50 cm\nRGB LED Matrix|Proto|3|399|8 × 8 · addressable\nLine Tracker Array|MakerLab|5|259|Five infrared channels\nUSB Serial Adapter|LinkLab|7|269|UART · 3.3 V\nSoldering Station Controller|Voltworks|6|899|Digital display · encoder"
    .split("\n")
    .map((row) => row.split("|"));
for (const [i, name] of cats.entries())
  await db.category.upsert({
    where: { slug: slug(name) },
    update: {},
    create: {
      name,
      slug: slug(name),
      description: "Browse " + name.toLowerCase(),
      imageUrl: "/products/" + products.findIndex((p) => +p[2] === i) + ".svg",
    },
  });
for (const [i, [name, brand, c, price, spec]] of products.entries()) {
  const imageUrl = "/products/" + i + ".svg";
  await db.product.upsert({
    where: { slug: slug(name) },
    update: {},
    create: {
      name,
      brand,
      slug: slug(name),
      sku: "NX-" + (1000 + i),
      category: { connect: { slug: slug(cats[+c]) } },
      stockQuantity: (i % 9) + 3,
      lowStockThreshold: 4,
      sellingPrice: price,
      originalPrice: String(+price + 100),
      isFeatured: [0, 1, 2, 3, 7, 8, 13, 15].includes(i),
      isActive: true,
      tags: spec.split(" · "),
      description:
        name +
        " by " +
        brand +
        ". " +
        spec +
        ". Reference illustration and example specifications for the demo catalog.",
      specifications: { Manufacturer: brand, Features: spec },
      images: { create: { imageUrl, altText: name, displayOrder: 0 } },
      movements: {
        create: {
          reason: "Demo opening stock",
          quantityChange: (i % 9) + 3,
          updatedBy: "seed",
        },
      },
    },
  });
}
await db.$disconnect();
