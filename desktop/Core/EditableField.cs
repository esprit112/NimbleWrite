using System;

namespace NimbleWrite.Desktop.Core;

/// <summary>
/// Is the focused control somewhere the writer can type? "Not read-only" alone isn't enough: checkboxes (such as the
/// sender icons in a mail list), radio buttons, sliders and drop-down lists all say their value can be changed.
/// </summary>
internal static class EditableField
{
    // UI Automation control type ids.
    internal const int Button = 50000, CheckBox = 50002, ComboBox = 50003, Edit = 50004, Hyperlink = 50005, ListItem = 50007,
        List = 50008, RadioButton = 50013, Slider = 50015, TreeItem = 50024, Custom = 50025, Group = 50026, DataGrid = 50028,
        DataItem = 50029, Document = 50030, Pane = 50033;

    /// <param name="valueReadOnly">What the ValuePattern says, or null if the control doesn't have one.</param>
    /// <param name="hasText">The control has a TextPattern.</param>
    /// <param name="textIsEditable">The TextPattern says its text isn't read-only. Only asked for when it matters.</param>
    /// <returns>Null if the writer can type there, else why not.</returns>
    public static string? Refusal(int controlType, bool? valueReadOnly, bool hasText, Func<bool> textIsEditable)
    {
        switch (controlType)
        {
            case Edit:
            case Document:
                if (valueReadOnly == null && !hasText) return "not a text field";
                return (valueReadOnly is bool ro ? !ro : textIsEditable()) ? null : "read-only";

            // Web editors report contenteditable boxes as groups, and search boxes with suggestions as combo boxes.
            // Both are only typing places if they carry editable text: a drop-down list has a value but no text.
            case ComboBox:
            case Group:
            case Custom:
            case Pane:
                if (!hasText) return "not a text field";
                return valueReadOnly != true && textIsEditable() ? null : "read-only";

            default:
                return "not a text field";
        }
    }
}
