package com.renaultstudio.app;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;
import com.renaultstudio.app.plugins.OBDLinkPlugin;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(OBDLinkPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
