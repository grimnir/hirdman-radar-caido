<script setup lang="ts">
import Button from "primevue/button";
import InputText from "primevue/inputtext";
import { ref } from "vue";

import { useSDK } from "@/plugins/sdk";

// Retrieve the SDK instance to interact with the backend
const sdk = useSDK();

const myVar = ref("Hello World");

// Ask the backend for its diagnostics; it answers "not wired" until the backend is wired.
const onGenerateClick = async () => {
  try {
    myVar.value = await sdk.backend.diagnostics();
  } catch (e) {
    sdk.window.showToast(String(e), { variant: "error" });
  }
};
</script>

<template>
  <div class="h-full flex justify-center items-center">
    <div class="flex flex-col gap-1">
      <Button label="Diagnostics" @click="onGenerateClick" />
      <InputText :model-value="myVar" readonly />
    </div>
  </div>
</template>
