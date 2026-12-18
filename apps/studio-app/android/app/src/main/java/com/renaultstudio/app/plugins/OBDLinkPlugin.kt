package com.renaultstudio.app.plugins

import android.Manifest
import android.annotation.SuppressLint
import android.app.PendingIntent
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothSocket
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbDeviceConnection
import android.hardware.usb.UsbManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Build
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import com.hoho.android.usbserial.driver.UsbSerialPort
import com.hoho.android.usbserial.driver.UsbSerialProber
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.Socket
import java.nio.charset.StandardCharsets
import java.util.UUID
import java.util.concurrent.Executors

/**
 * Native Capacitor Plugin for Renault Studio v1.0 on Android.
 *
 * Provides low-level serial I/O for:
 * 1. Bluetooth Classic SPP (UUID 00001101-0000-1000-8000-00805F9B34FB):
 *    vLinker FD, vLinker MC, OBDLink MX+/LX, ELM327 Bluetooth.
 * 2. USB OTG Host Serial (via usb-serial-for-android):
 *    vLinker FS USB (FTDI), OBDLink EX, CP210x, CH340, PL2303.
 */
@CapacitorPlugin(
    name = "OBDLink",
    permissions = [
        Permission(
            alias = "bluetooth",
            strings = [
                Manifest.permission.BLUETOOTH_CONNECT,
                Manifest.permission.BLUETOOTH_SCAN
            ]
        )
    ]
)
class OBDLinkPlugin : Plugin() {

    companion object {
        private val SPP_UUID: UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB")
        private const val ACTION_USB_PERMISSION = "com.renaultstudio.app.USB_PERMISSION"
    }

    private val ioExecutor = Executors.newSingleThreadExecutor()

    // Active transport state
    private var activeTransport: String? = null // "bluetooth" | "usb" | "wifi"
    private var btSocket: BluetoothSocket? = null
    private var btInput: InputStream? = null
    private var btOutput: OutputStream? = null
    private var wifiSocket: Socket? = null
    private var wifiInput: InputStream? = null
    private var wifiOutput: OutputStream? = null

    private var usbConnection: UsbDeviceConnection? = null
    private var usbPort: UsbSerialPort? = null
    private var currentBaudRate: Int = 115200

    private var pendingUsbConnectCall: PluginCall? = null

    private val usbPermissionReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == ACTION_USB_PERMISSION) {
                val granted = intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false)
                val call = pendingUsbConnectCall
                pendingUsbConnectCall = null
                if (call != null) {
                    if (granted) {
                        connectUsbInternal(call)
                    } else {
                        call.reject("Permiso USB OTG denegado por el usuario.")
                    }
                }
            }
        }
    }

    override fun load() {
        val filter = IntentFilter(ACTION_USB_PERMISSION)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            context.registerReceiver(usbPermissionReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            @Suppress("UnspecifiedRegisterReceiverFlag")
            context.registerReceiver(usbPermissionReceiver, filter)
        }
    }

    override fun handleOnDestroy() {
        try {
            context.unregisterReceiver(usbPermissionReceiver)
        } catch (_: Exception) {
        }
        closeActiveConnection()
        ioExecutor.shutdownNow()
    }

    @PluginMethod
    fun listDevices(call: PluginCall) {
        val requested = call.getString("transport", "all") ?: "all"
        if ((requested == "all" || requested == "bluetooth") &&
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
            getPermissionState("bluetooth") != PermissionState.GRANTED
        ) {
            requestPermissionForAlias("bluetooth", call, "bluetoothPermsCallback")
            return
        }
        enumerateDevices(call, requested)
    }

    @PermissionCallback
    private fun bluetoothPermsCallback(call: PluginCall) {
        if (getPermissionState("bluetooth") == PermissionState.GRANTED) {
            enumerateDevices(call, call.getString("transport", "all") ?: "all")
        } else {
            call.reject("Se requiere permiso BLUETOOTH_CONNECT en Android 12+ para detectar vLinker FD.")
        }
    }

    @SuppressLint("MissingPermission")
    private fun enumerateDevices(call: PluginCall, transportFilter: String) {
        val devicesArray = JSArray()

        // 1. Paired Bluetooth SPP Adapters
        if (transportFilter == "all" || transportFilter == "bluetooth") {
            val btManager = context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
            val btAdapter: BluetoothAdapter? = btManager?.adapter
            btAdapter?.bondedDevices?.forEach { dev ->
                val obj = JSObject()
                obj.put("id", dev.address)
                obj.put("name", dev.name ?: "OBD2 Bluetooth (${dev.address})")
                obj.put("transport", "bluetooth")
                obj.put("address", dev.address)
                devicesArray.put(obj)
            }
        }

        // 2. Attached USB OTG Serial Adapters (vLinker FS, FTDI, CP210x, CH340)
        if (transportFilter == "all" || transportFilter == "usb") {
            val usbManager = context.getSystemService(Context.USB_SERVICE) as? UsbManager
            if (usbManager != null) {
                val drivers = UsbSerialProber.getDefaultProber().findAllDrivers(usbManager)
                for (driver in drivers) {
                    val usbDev: UsbDevice = driver.device
                    val obj = JSObject()
                    obj.put("id", usbDev.deviceName)
                    obj.put(
                        "name",
                        usbDev.productName ?: "USB OBD2 (VID:${usbDev.vendorId} PID:${usbDev.productId})"
                    )
                    obj.put("transport", "usb")
                    obj.put("vendorId", usbDev.vendorId)
                    obj.put("productId", usbDev.productId)
                    devicesArray.put(obj)
                }
            }
        }

        val result = JSObject()
        result.put("devices", devicesArray)
        call.resolve(result)
    }

    @PluginMethod
    fun connect(call: PluginCall) {
        val transport = call.getString("transport") ?: "bluetooth"
        closeActiveConnection()

        if (transport == "wifi") {
            connectWifiInternal(call)
        } else if (transport == "bluetooth") {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
                getPermissionState("bluetooth") != PermissionState.GRANTED
            ) {
                requestPermissionForAlias("bluetooth", call, "connectBluetoothPermsCallback")
                return
            }
            connectBluetoothInternal(call)
        } else {
            connectUsbInternal(call)
        }
    }

    private fun connectWifiInternal(call: PluginCall) {
        val host = call.getString("host")?.trim().takeIf { !it.isNullOrEmpty() } ?: "192.168.0.10"
        val port = call.getInt("port", 35000) ?: 35000

        ioExecutor.execute {
            try {
                // Bind explicitly to the Wi-Fi network so Android 10+ does not route over 4G/5G
                // when the OBD2 hotspot reports no internet connectivity.
                var socket: Socket? = null
                val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
                if (cm != null) {
                    @Suppress("DEPRECATION")
                    for (net in cm.allNetworks) {
                        val caps = cm.getNetworkCapabilities(net)
                        if (caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) {
                            socket = net.socketFactory.createSocket()
                            break
                        }
                    }
                }
                if (socket == null) {
                    socket = Socket()
                }
                socket.tcpNoDelay = true
                socket.connect(InetSocketAddress(host, port), 4500)

                wifiSocket = socket
                wifiInput = socket.getInputStream()
                wifiOutput = socket.getOutputStream()
                activeTransport = "wifi"

                val devObj = JSObject()
                devObj.put("id", "$host:$port")
                devObj.put("name", "OBD2 Wi-Fi ($host:$port)")
                devObj.put("transport", "wifi")

                val res = JSObject()
                res.put("connected", true)
                res.put("device", devObj)
                call.resolve(res)
            } catch (e: Exception) {
                closeActiveConnection()
                call.reject("Error conectando OBD2 Wi-Fi ($host:$port): ${e.message}", e)
            }
        }
    }

    @PermissionCallback
    private fun connectBluetoothPermsCallback(call: PluginCall) {
        if (getPermissionState("bluetooth") == PermissionState.GRANTED) {
            connectBluetoothInternal(call)
        } else {
            call.reject("Permiso Bluetooth denegado.")
        }
    }

    @SuppressLint("MissingPermission")
    private fun connectBluetoothInternal(call: PluginCall) {
        val macAddress = call.getString("deviceId")
        if (macAddress.isNullOrBlank()) {
            call.reject("Falta deviceId (dirección MAC Bluetooth).")
            return
        }

        ioExecutor.execute {
            try {
                val btManager = context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
                val adapter = btManager?.adapter
                    ?: throw IOException("Adaptador Bluetooth no disponible en este dispositivo.")

                val device = adapter.getRemoteDevice(macAddress)
                adapter.cancelDiscovery()

                val socket = device.createRfcommSocketToServiceRecord(SPP_UUID)
                socket.connect()

                btSocket = socket
                btInput = socket.inputStream
                btOutput = socket.outputStream
                activeTransport = "bluetooth"

                val devObj = JSObject()
                devObj.put("id", device.address)
                devObj.put("name", device.name ?: macAddress)
                devObj.put("transport", "bluetooth")
                devObj.put("address", device.address)

                val res = JSObject()
                res.put("connected", true)
                res.put("device", devObj)
                call.resolve(res)
            } catch (e: Exception) {
                closeActiveConnection()
                call.reject("Error conectando Bluetooth SPP ($macAddress): ${e.message}", e)
            }
        }
    }

    private fun connectUsbInternal(call: PluginCall) {
        val deviceId = call.getString("deviceId")
        val baudRate = call.getInt("baudRate", 115200) ?: 115200
        val usbManager = context.getSystemService(Context.USB_SERVICE) as? UsbManager
        if (usbManager == null) {
            call.reject("USB Host Service no disponible.")
            return
        }

        val drivers = UsbSerialProber.getDefaultProber().findAllDrivers(usbManager)
        val driver = drivers.firstOrNull { deviceId.isNullOrBlank() || it.device.deviceName == deviceId }
        if (driver == null) {
            call.reject("No se encontró interfaz USB OTG compatible ($deviceId).")
            return
        }

        val usbDevice = driver.device
        if (!usbManager.hasPermission(usbDevice)) {
            pendingUsbConnectCall = call
            val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                PendingIntent.FLAG_MUTABLE
            } else {
                0
            }
            val permIntent = PendingIntent.getBroadcast(context, 0, Intent(ACTION_USB_PERMISSION), flags)
            usbManager.requestPermission(usbDevice, permIntent)
            return
        }

        ioExecutor.execute {
            try {
                val conn = usbManager.openDevice(usbDevice)
                    ?: throw IOException("No se pudo abrir la conexión USB OTG.")
                val port = driver.ports[0]
                port.open(conn)
                port.setParameters(baudRate, 8, UsbSerialPort.STOPBITS_1, UsbSerialPort.PARITY_NONE)
                port.dtr = true
                port.rts = true

                usbConnection = conn
                usbPort = port
                currentBaudRate = baudRate
                activeTransport = "usb"

                val devObj = JSObject()
                devObj.put("id", usbDevice.deviceName)
                devObj.put("name", usbDevice.productName ?: "vLinker FS USB OTG")
                devObj.put("transport", "usb")
                devObj.put("vendorId", usbDevice.vendorId)
                devObj.put("productId", usbDevice.productId)

                val res = JSObject()
                res.put("connected", true)
                res.put("device", devObj)
                call.resolve(res)
            } catch (e: Exception) {
                closeActiveConnection()
                call.reject("Error abriendo puerto USB OTG: ${e.message}", e)
            }
        }
    }

    @PluginMethod
    fun setBaudRate(call: PluginCall) {
        val baudRate = call.getInt("baudRate", 115200) ?: 115200
        ioExecutor.execute {
            try {
                val port = usbPort ?: throw IOException("No hay puerto USB OTG activo.")
                port.setParameters(baudRate, 8, UsbSerialPort.STOPBITS_1, UsbSerialPort.PARITY_NONE)
                currentBaudRate = baudRate
                call.resolve()
            } catch (e: Exception) {
                call.reject("Error cambiando baudrate a $baudRate: ${e.message}", e)
            }
        }
    }

    @PluginMethod
    fun sendRaw(call: PluginCall) {
        val cmd = call.getString("command")?.trim()?.uppercase()
        val timeoutMs = call.getInt("timeoutMs", 4000) ?: 4000
        if (cmd.isNullOrEmpty()) {
            call.reject("Comando vacío.")
            return
        }

        ioExecutor.execute {
            try {
                val payloadBytes = "$cmd\r".toByteArray(StandardCharsets.US_ASCII)
                val response = when (activeTransport) {
                    "bluetooth" -> exchangeBluetooth(payloadBytes, timeoutMs)
                    "wifi" -> exchangeStream(wifiInput, wifiOutput, payloadBytes, timeoutMs, "Wi-Fi TCP")
                    "usb" -> exchangeUsb(payloadBytes, timeoutMs)
                    else -> throw IOException("No hay interfaz OBD2 conectada.")
                }

                val res = JSObject()
                res.put("response", response)
                call.resolve(res)
            } catch (e: Exception) {
                call.reject("Error E/S OBD2 para '$cmd': ${e.message}", e)
            }
        }
    }

    private fun exchangeBluetooth(txBytes: ByteArray, timeoutMs: Int): String =
        exchangeStream(btInput, btOutput, txBytes, timeoutMs, "Bluetooth SPP")

    private fun exchangeStream(
        input: InputStream?,
        out: OutputStream?,
        txBytes: ByteArray,
        timeoutMs: Int,
        label: String
    ): String {
        val o = out ?: throw IOException("Stream TX $label cerrado.")
        val i = input ?: throw IOException("Stream RX $label cerrado.")

        while (i.available() > 0) {
            i.read()
        }

        o.write(txBytes)
        o.flush()

        val sb = StringBuilder()
        val deadline = System.currentTimeMillis() + timeoutMs
        val buf = ByteArray(256)

        while (System.currentTimeMillis() < deadline) {
            if (i.available() > 0) {
                val n = i.read(buf)
                if (n > 0) {
                    sb.append(String(buf, 0, n, StandardCharsets.US_ASCII))
                    val promptIdx = sb.indexOf(">")
                    if (promptIdx >= 0) {
                        return sb.substring(0, promptIdx).trim()
                    }
                }
            } else {
                Thread.sleep(5)
            }
        }
        throw IOException("Timeout ($timeoutMs ms) esperando prompt '>' por $label.")
    }

    private fun exchangeUsb(txBytes: ByteArray, timeoutMs: Int): String {
        val port = usbPort ?: throw IOException("Puerto USB OTG cerrado.")
        port.write(txBytes, 1000)

        val sb = StringBuilder()
        val deadline = System.currentTimeMillis() + timeoutMs
        val buf = ByteArray(512)

        while (System.currentTimeMillis() < deadline) {
            val remaining = (deadline - System.currentTimeMillis()).toInt().coerceAtLeast(10)
            val n = port.read(buf, remaining.coerceAtMost(250))
            if (n > 0) {
                sb.append(String(buf, 0, n, StandardCharsets.US_ASCII))
                val promptIdx = sb.indexOf(">")
                if (promptIdx >= 0) {
                    return sb.substring(0, promptIdx).trim()
                }
            }
        }
        throw IOException("Timeout ($timeoutMs ms) esperando prompt '>' por USB OTG ($currentBaudRate bps).")
    }

    @PluginMethod
    fun disconnect(call: PluginCall) {
        ioExecutor.execute {
            closeActiveConnection()
            call.resolve()
        }
    }

    @PluginMethod
    fun isConnected(call: PluginCall) {
        val res = JSObject()
        res.put("connected", activeTransport != null)
        call.resolve(res)
    }

    private fun closeActiveConnection() {
        activeTransport = null
        try { btInput?.close() } catch (_: Exception) {}
        try { btOutput?.close() } catch (_: Exception) {}
        try { btSocket?.close() } catch (_: Exception) {}
        btInput = null
        btOutput = null
        btSocket = null

        try { wifiInput?.close() } catch (_: Exception) {}
        try { wifiOutput?.close() } catch (_: Exception) {}
        try { wifiSocket?.close() } catch (_: Exception) {}
        wifiInput = null
        wifiOutput = null
        wifiSocket = null

        try { usbPort?.close() } catch (_: Exception) {}
        try { usbConnection?.close() } catch (_: Exception) {}
        usbPort = null
        usbConnection = null
    }
}
