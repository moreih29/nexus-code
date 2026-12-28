import { expect, test } from "bun:test";
import {
  matchingFolders,
  openFolderInput,
  sameFolder,
  splitFolderInput,
} from "../../../../../../src/renderer/components/workspace/add-workspace/folder-listing";

test("a typed path splits into its folder and the name being typed", () => {
  expect(splitFolderInput("/home/us")).toEqual({ dir: "/home", partial: "us" });
  expect(splitFolderInput("/us")).toEqual({ dir: "/", partial: "us" });
  expect(splitFolderInput("us")).toEqual({ dir: "", partial: "us" });
  expect(splitFolderInput("/odd\\name")).toEqual({ dir: "/", partial: "odd\\name" });
});

test("a Windows path splits at either separator and keeps the drive's root", () => {
  expect(splitFolderInput("C:\\Users\\us")).toEqual({ dir: "C:\\Users", partial: "us" });
  expect(splitFolderInput("C:\\us")).toEqual({ dir: "C:\\", partial: "us" });
  expect(splitFolderInput("C:/us")).toEqual({ dir: "C:/", partial: "us" });
});

test("a chosen folder is ready for the next name", () => {
  expect(openFolderInput("/home")).toBe("/home/");
  expect(openFolderInput("/")).toBe("/");
  expect(openFolderInput("C:\\Users")).toBe("C:\\Users\\");
});

test("a closing separator does not make another folder", () => {
  expect(sameFolder("/home/", "/home")).toBe(true);
  expect(sameFolder("C:/Users", "c:\\users\\")).toBe(true);
  expect(sameFolder("/Home", "/home")).toBe(false);
});

test("hidden folders are offered once shown or asked for", () => {
  const entries = [{ name: ".config" }, { name: "Code" }];
  expect(matchingFolders(entries, "", false)).toEqual([{ name: "Code" }]);
  expect(matchingFolders(entries, "", true)).toEqual(entries);
  expect(matchingFolders(entries, ".c", false)).toEqual([{ name: ".config" }]);
  expect(matchingFolders(entries, "c", false)).toEqual([{ name: "Code" }]);
});
